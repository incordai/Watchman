// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { extractJsonObject, limitSection } from "../../../shared/lib/jsonText";
import { formatSessionTitle, type HarnessId, type SessionMemoryLink } from "./session";

const MESSAGE_LIMIT = 8_000;
const TITLE_LIMIT = 50;

const THREAD_TITLE_PROMPT = `Generate a title that will help the user recognize this coding session weeks later.
Also identify one GitHub issue or pull request only when the user explicitly refers to it by number or URL.
Return JSON with exactly two keys: title and workItem.
workItem must be null or an object with exactly two keys: kind ("issue" or "pr") and number (a positive integer copied from the user message).
Never invent a work item number. If the reference is ambiguous or has no number, return null.
Do not call tools. Reply with JSON only.

Before answering, silently reduce the request to:
- Subject: What system, feature, or problem is this really about?
- Outcome: What does the user ultimately want to understand or change?
- Incidental instructions: What only describes how the agent should do the work?

Title the subject and outcome. Discard incidental instructions.

Editorial rules:
- 3-8 words, fewer than 40 characters.
- Use a compact noun phrase or clear action phrase.
- Capture the umbrella goal when the request lists several symptoms or steps.
- Name the product change, not the mock, plan, report, branch, or PR used to produce it.
- Models, subagents, tools, and output formats do not belong in the title unless they are themselves the topic.
- Do not claim the work is complete.
- Do not copy and truncate the user's message.
- Avoid quotes, labels, filler, and trailing punctuation.`;

export type GeneratedWorkItemHint = {
  kind: "issue" | "pr";
  number: number;
};

export type GeneratedSessionTitle = {
  title: string;
  workItem: GeneratedWorkItemHint | null;
};

export function shouldGenerateSessionTitle(
  isFirstTurn: boolean,
  placeholderTitle: boolean,
  refreshTitle = false,
): boolean {
  return refreshTitle || (isFirstTurn && placeholderTitle);
}

export function buildThreadTitlePrompt(message: string): string {
  return `${THREAD_TITLE_PROMPT}\n\nUser message:\n${limitSection(message, MESSAGE_LIMIT)}`;
}

const PROVIDER_ERROR_TITLE_RE =
  /can't use your .* subscription|organization does not have access|invalid api key|credit balance is too low|authentication_error|failed to authenticate|not logged in|please run .*login|rate_limit_error|billing_error|insufficient_quota|unauthorized/i;

function isProviderErrorTitle(text: string): boolean {
  return PROVIDER_ERROR_TITLE_RE.test(text);
}

export function sanitizeThreadTitle(raw: string): string {
  const normalized = raw
    .trim()
    .split(/\r?\n/g)[0]
    ?.trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!normalized || isProviderErrorTitle(normalized)) return "";
  if (normalized.length <= TITLE_LIMIT) return normalized;
  return `${normalized.slice(0, TITLE_LIMIT - 3).trimEnd()}...`;
}

function referencedNumber(message: string, number: number): boolean {
  return new RegExp(`(^|\\D)${number}(?=\\D|$)`).test(message);
}

export function parseGeneratedSessionTitle(
  raw: string,
  message: string,
): GeneratedSessionTitle | null {
  const json = extractJsonObject(raw);
  if (json) {
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === "object" && "title" in parsed) {
        const title = sanitizeThreadTitle(
          String((parsed as { title: unknown }).title),
        );
        if (title) {
          const candidate = (parsed as { workItem?: unknown }).workItem;
          const workItem =
            candidate && typeof candidate === "object"
              ? (candidate as { kind?: unknown; number?: unknown })
              : null;
          const kind = workItem?.kind;
          const number = workItem?.number;
          const validWorkItem: GeneratedWorkItemHint | null =
            (kind === "issue" || kind === "pr") &&
            typeof number === "number" &&
            Number.isSafeInteger(number) &&
            number > 0 &&
            referencedNumber(message, number)
              ? { kind, number }
              : null;
          return { title, workItem: validWorkItem };
        }
      }
    } catch {
      // Fall through to a bare-title parse when the model skipped JSON.
    }
  }

  const fallback = sanitizeThreadTitle(raw);
  if (!fallback || /[{}]/.test(fallback)) return null;
  const words = fallback.split(" ").filter(Boolean).length;
  if (words < 2 || words > 10) return null;
  return { title: fallback, workItem: null };
}

/**
 * THE ENGINE'S TITLE WINS (the owner, 2026-10-24: "ONE system — where the
 * memory engine has an API, Watchman uses it"): the engine titles every
 * session it keeps (its session record's `title`, `engineSessions.ts`), so
 * Watchman's own title (the first prompt's line, then THREAD_TITLE_PROMPT
 * through the adapters' generateTitle) is only the placeholder until the
 * engine has one. The new title and the link that remembers it, or null when
 * nothing changes: no engine title, no memory link to remember it by, the
 * owner named the session (`ownerTitle`), the engine's title is the one it
 * already wears, or someone renamed it after the last engine title. Applied
 * by App.tsx `onEngineSessions`.
 */
export function engineTitleUpdate(
  session: { title: string; harness: HarnessId; memoryLink?: SessionMemoryLink },
  engineTitle: string,
): { title: string; memoryLink: SessionMemoryLink } | null {
  const title = sanitizeThreadTitle(engineTitle);
  const link = session.memoryLink;
  if (!title || !link || link.ownerTitle || link.engineTitle === title) return null;
  if (link.engineTitle && session.title !== formatSessionTitle(session.harness, link.engineTitle)) return null;
  return { title: formatSessionTitle(session.harness, title), memoryLink: { ...link, engineTitle: title } };
}

/** Backwards-compatible title-only parser for callers that do not need metadata. */
export function parseGeneratedThreadTitle(raw: string): string | null {
  return parseGeneratedSessionTitle(raw, "")?.title ?? null;
}
