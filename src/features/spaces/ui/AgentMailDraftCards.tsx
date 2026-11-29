// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useDecisionFooterSlot } from "../../../app/shell/decisionFooterSlot";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import {
  MinimizeButton,
  MinimizedChipRow,
  type MinimizedChipSpec,
} from "../../../shared/ui/NoticeMinimize";
import { reasonText } from "../../notifications/model/errorNotices";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import { DRAFT_EVENT, decideDraft, parseDraft, waitingDrafts, type MailDraft } from "../model/agentMail";

/**
 * A reply an agent drafted from one of the owner's addresses, as a decision card in the notice stack (the owner, 2026-11-22:
 * nothing is sent by an agent; the owner sends, edits or discards). The draft's text is the agent's, written about mail that
 * anyone can send: it is shown as plain text, never as HTML, and no link in it is opened. Mounted once by App.tsx.
 */
export function AgentMailDraftCards() {
  const layer = useNoticeLayer();
  const footerSlot = useDecisionFooterSlot();
  const [drafts, setDrafts] = useState<MailDraft[]>([]);
  const [tucked, setTucked] = useState<ReadonlySet<string>>(() => new Set());

  const load = useCallback(() => {
    void waitingDrafts()
      .then(setDrafts)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    let stop: (() => void) | undefined;
    let gone = false;
    void listen<unknown>(DRAFT_EVENT, (event) => {
      const draft = parseDraft(event.payload);
      if (draft) setDrafts((all) => (all.some((d) => d.id === draft.id) ? all : [...all, draft]));
    })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      stop?.();
    };
  }, [load]);

  if (!layer || drafts.length === 0) return null;
  const tuckedDrafts = drafts.filter((draft) => tucked.has(draft.id));
  const shownDrafts = drafts.filter((draft) => !tucked.has(draft.id));
  const chips: MinimizedChipSpec[] = tuckedDrafts.map((draft) => ({
    key: draft.id,
    label: "Mail draft",
    title: draft.subject || "An agent wrote a reply",
    urgent: true,
    onRestore: () =>
      setTucked((prev) => {
        const next = new Set(prev);
        next.delete(draft.id);
        return next;
      }),
  }));

  return (
    <>
      {footerSlot && chips.length > 0 ? createPortal(<MinimizedChipRow items={chips} />, footerSlot) : null}
      {shownDrafts.length > 0 || (!footerSlot && chips.length > 0)
        ? createPortal(
            <div {...noticeGroup("decision")}>
              {shownDrafts.map((draft) => (
                <DraftCard
                  key={draft.id}
                  draft={draft}
                  onMinimize={() => setTucked((prev) => new Set(prev).add(draft.id))}
                  onDone={() => setDrafts((all) => all.filter((d) => d.id !== draft.id))}
                />
              ))}
              {footerSlot ? null : <MinimizedChipRow items={chips} />}
            </div>,
            layer,
          )
        : null}
    </>
  );
}

export function DraftCard({
  draft,
  onDone,
  onMinimize,
}: {
  draft: MailDraft;
  onDone: () => void;
  onMinimize?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState(draft.to);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (decision: "send" | "discard") => {
    setBusy(true);
    setError(null);
    try {
      await decideDraft(draft.id, decision, decision === "send" && editing ? { to, subject, body } : undefined);
      onDone();
    } catch (reason) {
      setError(decision === "send" ? `Not sent: ${reasonText(reason)}` : reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  const from = draft.fromName ? `${draft.fromName} <${draft.from}>` : draft.from;
  return (
    <article data-notice data-notice-id={draft.id} role="alertdialog" aria-label="An agent's reply, waiting for you" className="liquid-glass pointer-events-auto relative shrink-0 rounded-2xl px-3.5 py-3">
      {onMinimize ? (
        <span className="absolute top-2.5 right-2.5">
          <MinimizeButton onMinimize={onMinimize} />
        </span>
      ) : null}
      <span className={`block text-[12.5px] font-semibold text-content ${onMinimize ? "pr-7" : ""}`}>An agent wrote a reply: send it?</span>
      <span className="mt-1 block text-[11.5px] text-content/55">
        From {from} to {editing ? "" : draft.to}
      </span>
      {editing ? (
        <div className="mt-2 space-y-1.5">
          <input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className={INPUT} spellCheck={false} />
          <input aria-label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} className={INPUT} />
          <textarea aria-label="Message" value={body} onChange={(e) => setBody(e.target.value)} rows={6} className={`${INPUT} h-auto py-1.5`} />
        </div>
      ) : (
        <>
          <span className="mt-1.5 block text-[12px] font-medium text-content/80">{draft.subject}</span>
          <span className="mt-1 block max-h-40 overflow-y-auto whitespace-pre-wrap text-[12px] leading-relaxed text-content/70">{draft.body}</span>
        </>
      )}
      {error ? <span className="mt-1.5 block text-[11.5px] text-amber-400">{error}</span> : null}
      <div className="mt-2.5 flex justify-end gap-2">
        <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void decide("discard")}>
          Discard
        </button>
        {editing ? null : (
          <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => void decide("send")}>
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
    </article>
  );
}
