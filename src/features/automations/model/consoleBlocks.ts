// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Block } from "../../sessions/model/session";
import type { FeedPost, Finding } from "../../memory/model/ownerConsole";
import { OPEN_FINDING_STATUSES } from "../../memory/model/ownerConsole";

/*
 * The owner console shown as a Watchman transcript: the owner's messages are
 * user turns, the proxy's are assistant turns, and a finding waiting on the
 * owner is an approval, so it gets the same Allow / Deny as a session does. The
 * proxy's decision cards are not here: they need every answer the engine takes
 * (options, Revise, What is it?, the PIN), so `ConsoleChat.tsx` shows them as
 * `DecisionCard`s beside the conversation.
 */

export interface ConsoleTranscript {
  blocks: Block[];
  /** The approval ids in `blocks`, back to what they answer. */
  actions: Map<number, string>;
}

const PROXY_LOG_KINDS = new Set(["proxy", "idle"]);

/** The owner ↔ proxy conversation in time order: what was said, what the proxy did, its check-ins. */
export function proxyTranscript(posts: readonly FeedPost[]): Block[] {
  return [...posts]
    .sort((a, b) => a.at - b.at)
    .map((post): Block =>
      post.kind === "processing"
        ? { id: `post:${post.id}`, role: "system", text: post.text || "The proxy is working on it…" }
        : PROXY_LOG_KINDS.has(post.kind)
          ? { id: `post:${post.id}`, role: "system", text: post.text }
          : {
              id: `post:${post.id}`,
              role: post.by === "owner" ? "user" : "assistant",
              text: post.kind === "question" ? `**Question from the proxy**\n\n${post.text}` : post.text,
            },
    );
}

/** The proxy's latest question nobody has answered yet: the next owner message answers it. */
export function openQuestion(posts: readonly FeedPost[]): FeedPost | null {
  const questions = posts.filter((p) => p.kind === "question" && p.by !== "owner");
  for (let i = questions.length - 1; i >= 0; i--) {
    const q = questions[i];
    if (!posts.some((p) => p.replyTo === q.id && p.by === "owner")) return q;
  }
  return null;
}

/**
 * Who wrote each round, as the engine names them: `coder` is the CHECKER, which checks a finding against the code
 * and never edits it (`guard/audit.rs` coder_model); `watch` is one of the project's checks (`.incord/watch.toml`).
 */
const ROUND_AUTHOR: Record<string, string> = {
  auditor: "Auditor",
  coder: "Checker",
  watch: "Project check",
  agent: "Agent",
  system: "Incord",
};

/**
 * Each finding's argument between the auditor and the checker. An open one asks whether to dismiss it; kept, it
 * stays with the project's coding agent, which is handed it at its next turn. `kept` are the ones the owner chose
 * to keep while this view is open, which are not asked again.
 */
export function auditTranscript(findings: readonly Finding[], kept: ReadonlySet<string> = new Set()): ConsoleTranscript {
  const actions = new Map<number, string>();
  const blocks: Block[] = [];
  [...findings]
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .forEach((finding, index) => {
      const where = [finding.file, finding.symbol].filter(Boolean).join(" · ");
      blocks.push({
        id: `finding:${finding.id}`,
        role: "system",
        text: `${finding.category || "finding"} · severity ${finding.severity} · ${where} · ${finding.status.replace(/_/g, " ")}`,
      });
      finding.rounds.forEach((round, r) => {
        blocks.push({
          id: `finding:${finding.id}:${r}`,
          role: "assistant",
          text: `**${ROUND_AUTHOR[round.author] ?? round.author}:** ${round.text}`,
        });
      });
      if (OPEN_FINDING_STATUSES.includes(finding.status) && !kept.has(finding.id)) {
        const requestId = index + 1;
        actions.set(requestId, finding.id);
        blocks.push({
          id: `finding:${finding.id}:act`,
          role: "tool",
          text: `Dismiss the finding in ${where}?`,
          tool: {
            title: `Dismiss the finding in ${where}?`,
            kind: "other",
            status: "Allow dismisses it; Deny keeps it for the project's coding agent, handed it at its next turn",
          },
          approval: { requestId },
        });
      }
    });
  return { blocks, actions };
}
