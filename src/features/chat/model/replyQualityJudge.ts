// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * LIVE REPLY QUALITY JUDGE + SELF-CORRECTION FOR WATCHMAN CHAT:
 * Evaluates a candidate assistant reply against Watchman's real requirements
 * (<1ms deterministic check — zero extra latency on good replies). When a reply
 * misses the mark (e.g. ignored injected live Inveda/personal data, skipped a
 * requested Whiteboard drawing, gave a generic/modest AI refusal, tacked on an
 * unrelated "Did you know?" fact, or dumped raw voice-breaking markdown/scores),
 * Chat tells the user "I think I can do better — just a moment…" and retries
 * once with exact feedback, while also queueing the turn to Inagent's background
 * Heartbeat Reply-Judge so durable lessons are saved into Assistant AI DNA.
 */

import { inagentHttp } from "./inagentClient";

export type ReplyJudgeIssueCode =
  | "whiteboard_missing_draw"
  | "ignored_live_data"
  | "unrelated_did_you_know"
  | "voice_format_clutter"
  | "missed_dna_question"
  | "generic_or_empty";

export interface ReplyJudgeIssue {
  code: ReplyJudgeIssueCode;
  severity: "high" | "medium";
  detail: string;
}

export interface ReplyJudgeInput {
  question: string;
  reply: string;
  chatWindow: boolean;
  whiteboardRequested: boolean;
  whiteboardCallsExecuted: number;
  whiteboardFailed: boolean;
  hasLiveData: boolean;
  hasMissingDnaTask: boolean;
}

export interface ReplyJudgeVerdict {
  pass: boolean;
  needsRetry: boolean;
  issues: ReplyJudgeIssue[];
  retryInstructions: string;
}

export const SELF_CORRECT_MESSAGE = "I think I can do better — just a moment…";

const FALSE_NO_ACCESS_RE =
  /\b(?:i (?:don't|do not|cannot|can't) have (?:access to|real[- ]?time|live)|as an ai(?: language model)?,?\s+i (?:don't|do not|cannot|can't)|my knowledge cutoff|i cannot browse the internet|i don't have access to your (?:email|inbox|calendar|whatsapp|accounts?))\b/i;

const GENERIC_AI_REFUSAL_RE =
  /\b(?:as an ai language model|i'?m just an ai|i am just an ai)\b/i;

const FOCUSED_DOMAIN_Q_RE =
  /\b(?:grow|growth|business|company|companies|marketing|startup|bitcoin|btc|crypto|stock|stocks|earnings|10-?k|finance|revenue|benchmark|benchmarks|project|product|whiteboard|chart|graph|code|bug|error|deploy|stressed|anxious|sad|lonely|frustrated|stuck|motivated|motivation)\b/i;

const UNRELATED_TRIVIA_RE =
  /\bdid you know\b[^.\n]{0,180}\b(?:cortisol|adenosine|caffeine|half-?life|sunlight|circadian|melatonin|water overnight|stanford study|walking boosts|gottman|zeigarnik|physiological sigh|baylor sleep)\b/i;

const RAW_MARKDOWN_HEADING_RE = /(?:^|\n)#{1,3}\s+\S/;
const RAW_SCORE_CLUTTER_RE = /\(\s*\d+\s*(?:pts?|points?|upvotes?|↑)\s*\)/i;
const DEBUGGING_OR_STOP_RE =
  /\b(?:error|exception|stack trace|crash|bug|fix|compile|cargo|vitest|typescript|stop asking|don't ask|no questions)\b/i;

/**
 * Deterministically evaluates whether `reply` met Watchman's quality & requirement bar
 * for `question`. Fast (<1ms) and zero-token on passing replies.
 */
export function judgeChatReply(input: ReplyJudgeInput): ReplyJudgeVerdict {
  const issues: ReplyJudgeIssue[] = [];
  const q = input.question.trim();
  const r = input.reply.trim();

  if (r.length < 16 || GENERIC_AI_REFUSAL_RE.test(r)) {
    issues.push({
      code: "generic_or_empty",
      severity: "high",
      detail: "Reply was empty or used a generic 'as an AI language model' refusal instead of a direct, sharp, personalized answer.",
    });
  }

  if (input.whiteboardRequested && (input.whiteboardCallsExecuted === 0 || input.whiteboardFailed)) {
    issues.push({
      code: "whiteboard_missing_draw",
      severity: "high",
      detail:
        "The user asked for a Whiteboard visual/chart/diagram, but no valid drawing succeeded on the board. Emit a valid ```whiteboard``` block with `open_board` and schema-exact `draw_chart`/`draw_plot`/`draw_math`/`draw_mermaid` with `\"fresh\":true`.",
    });
  }

  if (input.hasLiveData && FALSE_NO_ACCESS_RE.test(r)) {
    issues.push({
      code: "ignored_live_data",
      severity: "high",
      detail:
        "Watchman ALREADY injected live local data (Inveda / Inbrowse / Email / Calendar / Connectors), yet the reply falsely claimed it lacked live access. Answer directly using the live data provided in the prompt.",
    });
  }

  if (FOCUSED_DOMAIN_Q_RE.test(q) && UNRELATED_TRIVIA_RE.test(r)) {
    issues.push({
      code: "unrelated_did_you_know",
      severity: "high",
      detail:
        "The reply pasted an unrelated 'Did you know?' coffee/sleep/walking trivia tip onto a focused business, personal, or technical question. Drop unrelated trivia and focus deeply on the user's real question.",
    });
  }

  if (input.chatWindow && (RAW_MARKDOWN_HEADING_RE.test(r) || RAW_SCORE_CLUTTER_RE.test(r))) {
    issues.push({
      code: "voice_format_clutter",
      severity: "medium",
      detail:
        "Personal chat reply included raw Markdown headings (# / ##) or raw point counts like '(50 pts)'. Rewrite in smooth, natural spoken paragraphs.",
    });
  }

  const shouldHaveDnaQuestion =
    input.chatWindow &&
    input.hasMissingDnaTask &&
    !input.whiteboardRequested &&
    q.length >= 12 &&
    !DEBUGGING_OR_STOP_RE.test(q);
  if (shouldHaveDnaQuestion && !r.includes("?")) {
    issues.push({
      code: "missed_dna_question",
      severity: "medium",
      detail:
        "Personal chat turn forgot to close with ONE short, warm, natural 1-sentence question to help fill an empty field in the owner's User DNA list.",
    });
  }

  const highCount = issues.filter((i) => i.severity === "high").length;
  const needsRetry = highCount > 0 || issues.length >= 2;
  const retryInstructions = needsRetry
    ? [
        "<watchman_reply_judge_retry>",
        "Your previous draft did not meet Watchman's requirements. Explain your answer again in a clearer, fresher, more deeply personalized way that fixes EVERY issue below:",
        ...issues.map((i, idx) => `${idx + 1}. [${i.code}] ${i.detail}`),
        "Do NOT mention this judge or apologize verbosely — jump straight into the much stronger answer.",
        "</watchman_reply_judge_retry>",
      ].join("\n")
    : "";

  return {
    pass: issues.length === 0,
    needsRetry,
    issues,
    retryInstructions,
  };
}

/**
 * Fire-and-forget telemetry handoff of `(question, reply, judgeIssues)` to Inagent's
 * background Heartbeat Reply-Judge (`POST /v1/personal/judge/record`) so recurring
 * mistakes are turned into durable Assistant AI DNA rules automatically.
 */
export function recordReplyJudgeTurn(payload: {
  question: string;
  reply: string;
  mode: string;
  issues: readonly ReplyJudgeIssue[];
  retried: boolean;
  hadLiveData: boolean;
  hadWhiteboard: boolean;
}): void {
  const q = payload.question.trim();
  const r = payload.reply.trim();
  if (!q || !r) return;
  void inagentHttp(
    "POST",
    "/v1/personal/judge/record",
    {
      question: q.slice(0, 600),
      reply: r.slice(0, 1200),
      mode: payload.mode,
      issues: payload.issues.map((i) => `${i.code}: ${i.detail}`),
      retried: payload.retried,
      had_live_data: payload.hadLiveData,
      had_whiteboard: payload.hadWhiteboard,
    },
    undefined,
  ).catch(() => {
    // Non-fatal when Inagent is offline.
  });
}
