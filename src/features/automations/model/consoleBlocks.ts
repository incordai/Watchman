import type { Block } from "../../sessions/model/session";
import type { FeedPost, Finding, OwnerCard } from "../../memory/model/ownerConsole";
import { OPEN_FINDING_STATUSES } from "../../memory/model/ownerConsole";

/*
 * The owner console shown as a Watchman transcript: the owner's messages are
 * user turns, the proxy's are assistant turns, and a card or finding waiting on
 * the owner is an approval, so it gets the same Allow / Deny as a session does.
 */

export interface ConsoleTranscript {
  blocks: Block[];
  /** The approval ids in `blocks`, back to what they answer. */
  actions: Map<number, string>;
}

const PROXY_LOG_KINDS = new Set(["proxy", "idle"]);

/** The owner ↔ proxy conversation, with the project's waiting cards in time order. */
export function proxyTranscript(posts: readonly FeedPost[], cards: readonly OwnerCard[]): ConsoleTranscript {
  const actions = new Map<number, string>();
  const entries: { at: number; block: Block }[] = posts.map((post) => ({
    at: post.at,
    block:
      post.kind === "processing"
        ? { id: `post:${post.id}`, role: "system", text: post.text || "The proxy is working on it…" }
        : PROXY_LOG_KINDS.has(post.kind)
          ? { id: `post:${post.id}`, role: "system", text: post.text }
          : {
              id: `post:${post.id}`,
              role: post.by === "owner" ? "user" : "assistant",
              text: post.kind === "question" ? `**Question from the proxy**\n\n${post.text}` : post.text,
            },
  }));
  cards.forEach((card, index) => {
    const requestId = index + 1;
    actions.set(requestId, card.token);
    const note = card.proxyNote ? `\n\nProxy: ${card.proxyNote}` : "";
    entries.push({
      at: card.createdAt,
      block: {
        id: `card:${card.token}`,
        role: "tool",
        text: card.title,
        tool: {
          title: card.title,
          kind: card.source || "decision",
          status: card.proxyReviewed ? "Waiting on you" : "The proxy is reviewing it",
          detail: `Severity ${card.severity}${card.pinRequired ? " · needs your PIN" : ""}\n${card.detail}${note}`,
        },
        approval: { requestId },
      },
    });
  });
  entries.sort((a, b) => a.at - b.at);
  return { blocks: entries.map((e) => e.block), actions };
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

const ROUND_AUTHOR: Record<string, string> = {
  auditor: "Auditor",
  coder: "Fixer",
  agent: "Agent",
  system: "Incord",
};

/** Each finding's argument between the auditor and the fixer; an open one asks to apply the fix. */
export function auditTranscript(findings: readonly Finding[]): ConsoleTranscript {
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
      if (OPEN_FINDING_STATUSES.includes(finding.status)) {
        const requestId = index + 1;
        actions.set(requestId, finding.id);
        blocks.push({
          id: `finding:${finding.id}:act`,
          role: "tool",
          text: `Apply the fix to ${where}`,
          tool: {
            title: `Apply the fix to ${where}`,
            kind: "edit",
            status: "Allow applies it, gated by the test command; Deny dismisses the finding",
          },
          approval: { requestId },
        });
      }
    });
  return { blocks, actions };
}
