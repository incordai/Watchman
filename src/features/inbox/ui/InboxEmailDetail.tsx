// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { LoaderCircle, Mail, PenLine } from "../../../shared/ui/icons";
import { PrivateEmail } from "../../../shared/ui/PrivateEmail";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { reasonText } from "../../notifications/model/errorNotices";
import { openEmailItem, unreadByAddress, type OpenedEmail } from "../model/agentMailInbox";
import { inboxItemKey, type InboxItem } from "../model/githubTasks";
import { isInboxEntryUnseen, useInboxSeenTick } from "../model/inboxSeen";

/** Each address in the Email list with its unread count (info@ 2, support@ 0). */
export function EmailAddressCounts({ items }: { items: readonly InboxItem[] }) {
  useInboxSeenTick();
  const counts = unreadByAddress(items, (item) => isInboxEntryUnseen({ key: inboxItemKey(item), updatedAt: item.updatedAt }));
  if (counts.size === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 px-1.5 pb-1">
      {[...counts].map(([address, unread]) => (
        <span key={address} className="inline-flex items-center rounded bg-content/8 px-1.5 py-0.5 text-[11px] text-content/60" title={`${unread} unread`}>
          <PrivateEmail email={address} />
          {unread > 0 ? <span className="ml-1 font-semibold text-accent">{unread}</span> : null}
        </span>
      ))}
    </div>
  );
}

/**
 * One email in the Inbox, opened: sender, address, time, subject and its text. Mail is written by anyone, so it is shown as
 * plain text only (React escapes it; `whitespace-pre-wrap` keeps its lines): never HTML or Markdown, and no link in it is made
 * clickable or opened. Used by `InboxView.tsx` for an item whose provider is "email" (`agentMailInbox.ts`).
 */
export function InboxEmailDetail({
  item,
  onDraftReply,
}: {
  item: InboxItem;
  onDraftReply?: (draft: { to: string; subject: string; body: string }) => void;
}) {
  const [opened, setOpened] = useState<OpenedEmail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    openEmailItem(item).then(
      (message) => !gone && setOpened(message),
      (reason: unknown) => !gone && setError(reasonText(reason)),
    );
    return () => {
      gone = true;
    };
  }, [item]);

  const at = Date.parse(item.updatedAt);
  const when = Number.isFinite(at) && at > 0 ? new Date(at).toLocaleString() : "";
  const sender = opened?.from || item.assignees[0]?.login;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-5 py-4 text-content">
      <div className="flex items-start gap-2">
        <Mail className="mt-0.5 size-4 shrink-0 text-content/45" strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold break-words">{opened?.subject || item.title}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-1 text-[12px] text-content/55 break-words">
            <span>From</span>
            {sender ? <PrivateText value={sender} label="user ID" /> : <span>unknown</span>}
            <span>to</span>
            {item.identifier ? <PrivateText value={item.identifier} label="user ID" /> : null}
            {when ? <span>· {when}</span> : null}
          </p>
          <p className="mt-0.5 text-[11.5px] text-content/40">{item.teamName}</p>
        </div>
        {onDraftReply && sender ? (
          <button
            type="button"
            title="Draft reply"
            aria-label="Draft reply"
            onClick={() => {
              const subj = opened?.subject || item.title;
              onDraftReply({
                to: sender,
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
      <p className="mt-3 text-[11.5px] text-amber-400/90">Written by the sender: links in it are not opened, and it is shown as plain text.</p>
      {error ? (
        <p role="alert" className="mt-3 text-[12px] text-red-400">
          {error}
        </p>
      ) : opened ? (
        <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-[12.5px] leading-relaxed text-content/80">{opened.text}</pre>
      ) : (
        <div className="mt-6 flex justify-center text-content/40">
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
        </div>
      )}
    </div>
  );
}
