// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { withoutReplyTopic } from "../../memory/model/memoryTopic";
import type { BtwThread } from "../model/session";
import { AgentMarkdown } from "./AgentMarkdown";

/**
 * A turn's side questions (`/btw`, and voice sent while the agent worked), in
 * the chat under the turn they were asked about (the owner, 2026-10-25: "keep
 * these chats in the same window, why do we need a new UI"). They were saved
 * on the turn all along (`block.btwThreads`), but only the `/btw` sheet drew
 * them, so closing it looked like losing them. Read-only: asking goes through
 * the sheet, as before.
 */
export function BtwInline({ threads }: { threads: BtwThread[] }) {
  const shown = threads.filter((thread) => thread.messages.length > 0 || thread.status === "running");
  if (shown.length === 0) return null;
  return (
    <div className="btw-inline mx-4 mt-1 mb-2 flex flex-col gap-2" data-btw-inline>
      {shown.map((thread) => (
        <section
          key={thread.id}
          aria-label="Side question"
          className="rounded-lg border-l-2 border-accent/50 bg-content/[0.03] px-3 py-2"
        >
          <div className="mb-1 text-[10.5px] font-semibold tracking-[0.06em] text-content/45 uppercase">
            By the way
          </div>
          {thread.messages.map((message) =>
            message.role === "user" ? (
              <p key={message.id} className="text-[13px] font-medium whitespace-pre-wrap text-content/80">
                {message.text}
              </p>
            ) : (
              <div key={message.id} className="mt-1">
                {/* The reply's `Topic:` line is for memory, never shown (memoryTopic.ts `withoutReplyTopic`). */}
                <AgentMarkdown text={withoutReplyTopic(message.text)} />
              </div>
            ),
          )}
          {thread.status === "running" ? (
            <p className="mt-1 text-[12px] text-content/45">Answering…</p>
          ) : null}
          {thread.status === "error" && thread.error ? (
            <p className="mt-1 text-[12px] text-red-400">{thread.error}</p>
          ) : null}
        </section>
      ))}
    </div>
  );
}
