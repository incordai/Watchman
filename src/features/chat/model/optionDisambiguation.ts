// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Voice-Friendly Option A / Option B / Option C Disambiguation Engine
 *
 * Whenever >= 2 valid targets, browsers, assets, or paths exist for a request
 * (e.g. creating a Twitter/X post when Chrome is open AND Watchman is available,
 * opening a link when both Chrome and Watchman Browser are active, or addressing
 * multiple open coding sessions), Watchman NEVER guesses silently and NEVER asks
 * an awkward open-ended question.
 *
 * Instead it presents crisp labeled choices (`Option A`, `Option B`, `Option C`)
 * and resolves voice/text replies (`"Option A"`, `"B"`, `"option bee"`, `"first one"`,
 * `"second"`, `"chrome"`, `"watchman"`, `"cancel"`) deterministically in 0ms.
 */

import { getIncuSession } from "./incuClient";
import { getCodingBridgeHost } from "./codingBridge";
import { loadOpenLinksInWatchman } from "../../settings/model/displayPrefs";

export type OptionLetter = "A" | "B" | "C" | "D";

export interface DisambiguationOption {
  letter: OptionLetter;
  label: string;
  /** Keywords that also select this option if spoken/typed (e.g. ["chrome", "browser"]). */
  keywords?: string[];
  /** Explicit unambiguous prompt to continue with once this option is chosen. */
  clarifiedPrompt: string;
  /** Optional direct fast-path executor (0 LLM tokens). */
  execute?: () => Promise<{ ok: boolean; reply: string; toolsUsed: string[] }>;
}

export interface PendingDisambiguation {
  id: string;
  chatId: string;
  createdAt: number;
  originalRequest: string;
  question: string;
  options: DisambiguationOption[];
}

export const OPTION_DISAMBIGUATION_PROMPT_RULE = [
  "DISAMBIGUATION RULE (Option A / B / C for Voice & Chat):",
  "- Whenever >= 2 valid targets, browsers, accounts, sessions, or approaches could satisfy the user's request and guessing might pick the wrong one (e.g., Chrome browser vs Watchman Browser/assistant, Coding Session A vs Session B, Watchman Page/Note vs disk file), DO NOT guess silently and DO NOT ask a rambling open-ended question.",
  "- Present 2 to 3 crisp labeled choices using exact `Option A:`, `Option B:`, (optional `Option C:`) lines, each <= 14 words, and end with: `Say or type Option A or Option B.`",
].join("\n");

const PENDING_TTL_MS = 5 * 60 * 1000;
const pendingByChat = new Map<string, PendingDisambiguation>();

export function getPendingDisambiguation(chatId: string, now = Date.now()): PendingDisambiguation | null {
  const entry = pendingByChat.get(chatId);
  if (!entry) return null;
  if (now - entry.createdAt > PENDING_TTL_MS) {
    pendingByChat.delete(chatId);
    return null;
  }
  return entry;
}

export function setPendingDisambiguation(entry: PendingDisambiguation): void {
  pendingByChat.set(entry.chatId, entry);
}

export function clearPendingDisambiguation(chatId: string): void {
  pendingByChat.delete(chatId);
}

export function clearAllPendingDisambiguations(): void {
  pendingByChat.clear();
}

/** Format a crisp, voice-friendly Option A / Option B / Option C prompt. */
export function formatDisambiguationPrompt(
  question: string,
  options: readonly Pick<DisambiguationOption, "letter" | "label">[],
): string {
  const lines = [question.trim(), ""];
  for (const opt of options) {
    lines.push(`- **Option ${opt.letter}**: ${opt.label}`);
  }
  const letters = options.map((o) => `Option ${o.letter}`);
  const promptTail =
    letters.length === 2
      ? `${letters[0]} or ${letters[1]}`
      : `${letters.slice(0, -1).join(", ")}, or ${letters[letters.length - 1]}`;
  lines.push("", `Say or type **${promptTail}**.`);
  return lines.join("\n");
}

const CANCEL_CHOICE_RE = /^(?:cancel|never\s*mind|nevermind|none|stop|skip|abort|no\s+thanks)[.!?]*$/i;

/**
 * Voice-resilient parser for Option A / B / C / D replies (handles STT homophones like
 * "option bee", "option sea", "option hey", "first one", "number 2", etc.).
 */
export function parseOptionChoiceLetter(raw: string): OptionLetter | "cancel" | null {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:'"]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || clean.length > 64) return null;
  if (CANCEL_CHOICE_RE.test(clean)) return "cancel";

  // Direct letter / "option A" / "go with B" / "pick option C" / STT homophones
  const explicit =
    /^(?:(?:please\s+)?(?:option|choice|pick|choose|use|go\s+with|select|do|try|number)\s+)?(a|hey|eh|ay|1|one|first(?:\s+one)?|b|be|bee|2|two|second(?:\s+one)?|c|see|sea|3|three|third(?:\s+one)?|d|dee|4|four|fourth(?:\s+one)?)(?:\s+(?:please|thanks))?$/i.exec(
      clean,
    );
  if (explicit) {
    const tok = explicit[1].toLowerCase();
    if (tok === "a" || tok === "hey" || tok === "eh" || tok === "ay" || tok === "1" || tok === "one" || tok.startsWith("first")) {
      // Guard bare "hey" without "option" so greetings never trigger Option A
      if (tok === "hey" && !/\b(?:option|choice|pick|choose|go\s+with|select)\b/i.test(clean)) {
        return null;
      }
      return "A";
    }
    if (tok === "b" || tok === "be" || tok === "bee" || tok === "2" || tok === "two" || tok.startsWith("second")) {
      if ((tok === "be") && !/\b(?:option|choice|pick|choose|go\s+with|select)\b/i.test(clean)) {
        return null;
      }
      return "B";
    }
    if (tok === "c" || tok === "see" || tok === "sea" || tok === "3" || tok === "three" || tok.startsWith("third")) {
      if ((tok === "see" || tok === "sea") && !/\b(?:option|choice|pick|choose|go\s+with|select)\b/i.test(clean)) {
        return null;
      }
      return "C";
    }
    if (tok === "d" || tok === "dee" || tok === "4" || tok === "four" || tok.startsWith("fourth")) {
      return "D";
    }
  }
  return null;
}

/**
 * Extracts labeled `Option A: ...` / `Option B: ...` lines from a prior assistant message
 * so even spontaneous LLM-generated Option A/B/C questions resolve cleanly by voice.
 */
export function extractOptionsFromAssistantText(
  assistantText: string,
): Array<{ letter: OptionLetter; label: string }> {
  const out: Array<{ letter: OptionLetter; label: string }> = [];
  const seen = new Set<OptionLetter>();
  const re = /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*\*)?Option\s+([A-D])(?:\*\*)?\s*[:\-–—]\s*(.+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(assistantText))) {
    const letter = m[1].toUpperCase() as OptionLetter;
    const label = m[2].replace(/\*\*/g, "").trim();
    if (label && !seen.has(letter)) {
      seen.add(letter);
      out.push({ letter, label });
    }
  }
  return out;
}

export type ResolveDisambiguationResult =
  | { kind: "none" }
  | { kind: "cancelled"; reply: string }
  | { kind: "executed"; ok: boolean; reply: string; toolsUsed: string[]; chosenLetter: OptionLetter }
  | { kind: "clarified"; clarifiedPrompt: string; chosenLetter: OptionLetter; chosenLabel: string };

/**
 * Resolves a user's voice/text reply against either:
 *   1. An active structured `PendingDisambiguation` for `chatId`, OR
 *   2. Labeled `Option A:` / `Option B:` choices in the previous assistant reply.
 */
export async function resolveOptionDisambiguationReply(params: {
  chatId: string;
  userText: string;
  lastAssistantText?: string;
}): Promise<ResolveDisambiguationResult> {
  const pending = getPendingDisambiguation(params.chatId);
  const letterOrCancel = parseOptionChoiceLetter(params.userText);

  if (pending) {
    if (letterOrCancel === "cancel") {
      clearPendingDisambiguation(params.chatId);
      return { kind: "cancelled", reply: "Cancelled." };
    }

    let chosen: DisambiguationOption | undefined;
    if (letterOrCancel) {
      chosen = pending.options.find((o) => o.letter === letterOrCancel);
    } else if (params.userText.trim().length <= 48) {
      // Short keyword match (e.g., "use chrome", "watchman", "clipboard")
      const lower = params.userText.toLowerCase();
      const matched = pending.options.filter((opt) =>
        (opt.keywords ?? []).some((kw) => lower.includes(kw.toLowerCase())),
      );
      if (matched.length === 1) {
        chosen = matched[0];
      }
    }

    if (!chosen) {
      // User moved on to a fresh request — clear stale disambiguation so we never trap them.
      clearPendingDisambiguation(params.chatId);
      return { kind: "none" };
    }

    clearPendingDisambiguation(params.chatId);
    if (chosen.execute) {
      const execRes = await chosen.execute();
      return {
        kind: "executed",
        ok: execRes.ok,
        reply: execRes.reply,
        toolsUsed: execRes.toolsUsed,
        chosenLetter: chosen.letter,
      };
    }
    return {
      kind: "clarified",
      clarifiedPrompt: chosen.clarifiedPrompt,
      chosenLetter: chosen.letter,
      chosenLabel: chosen.label,
    };
  }

  // Fallback: expand "Option A" / "Option B" against the previous assistant turn's labeled options.
  if (letterOrCancel && letterOrCancel !== "cancel" && params.lastAssistantText) {
    const priorOptions = extractOptionsFromAssistantText(params.lastAssistantText);
    if (priorOptions.length >= 2) {
      const hit = priorOptions.find((o) => o.letter === letterOrCancel);
      if (hit) {
        return {
          kind: "clarified",
          clarifiedPrompt: `User selected Option ${hit.letter}: ${hit.label}. Proceed directly with Option ${hit.letter}.`,
          chosenLetter: hit.letter,
          chosenLabel: hit.label,
        };
      }
    }
  }

  return { kind: "none" };
}

const EXPLICIT_BROWSER_OR_WATCHMAN_RE =
  /\b(in\s+chrome|using\s+chrome|on\s+chrome|in\s+brave|using\s+brave|in\s+safari|in\s+edge|in\s+firefox|in\s+arc|using\s+watchman|in\s+watchman|via\s+watchman|watchman\s+browser|copy\s+to\s+clipboard|just\s+write)\b/i;

const SOCIAL_POST_INTENT_RE =
  /\b(?:create|write|make|draft|compose|post|publish|share)\s+(?:a\s+|an\s+|new\s+)?(?:(?:twitter|x\.com|x|tweet|linkedin|threads|reddit|bluesky)\s+(?:post|tweet|thread|update)|tweet)\b|\bpost\s+(?:this\s+|that\s+|it\s+|a\s+message\s+)?(?:on|to)\s+(?:twitter|x\.com|x|linkedin|threads|reddit|bluesky)\b/i;

function detectSocialPlatformName(text: string): { key: string; display: string; siteUrl: string } {
  const lower = text.toLowerCase();
  if (/\blinkedin\b/.test(lower)) return { key: "linkedin", display: "LinkedIn", siteUrl: "linkedin.com" };
  if (/\bthreads\b/.test(lower)) return { key: "threads", display: "Threads", siteUrl: "threads.net" };
  if (/\breddit\b/.test(lower)) return { key: "reddit", display: "Reddit", siteUrl: "reddit.com" };
  if (/\bbluesky|bsky\b/.test(lower)) return { key: "bluesky", display: "Bluesky", siteUrl: "bsky.app" };
  return { key: "x", display: "X (Twitter)", siteUrl: "x.com" };
}

const EXTERNAL_BROWSER_NAMES = new Set([
  "google chrome",
  "chrome",
  "brave",
  "brave browser",
  "safari",
  "microsoft edge",
  "edge",
  "firefox",
  "arc",
]);

function isExternalBrowserName(name: string | null | undefined): boolean {
  if (!name) return false;
  return EXTERNAL_BROWSER_NAMES.has(name.trim().toLowerCase());
}

/**
 * Inspects a fresh user request + live Watchman/Incu context to detect when >= 2
 * valid assets/routes could cause confusion, returning an Option A/B/C disambiguation
 * prompt (and storing it for instant voice/text resolution on the next turn).
 */
export function detectAndStoreAmbiguousRequest(params: {
  chatId: string;
  userText: string;
  /** Optional test overrides so unit tests stay deterministic without mocking globals. */
  activeExternalBrowser?: string | null;
  watchmanBrowserEnabled?: boolean;
}): { reply: string; pending: PendingDisambiguation } | null {
  const clean = params.userText.trim();
  if (!clean || clean.length > 320) return null;

  // Never interrupt if user already specified an explicit browser/asset or explicitly picked an option.
  if (EXPLICIT_BROWSER_OR_WATCHMAN_RE.test(clean)) return null;
  if (parseOptionChoiceLetter(clean) !== null) return null;

  const incu = getIncuSession();
  const activeBrowser =
    params.activeExternalBrowser !== undefined
      ? params.activeExternalBrowser
      : isExternalBrowserName(incu.activeBrowser)
        ? incu.activeBrowser
        : isExternalBrowserName(incu.activeApp)
          ? incu.activeApp
          : null;
  const watchmanBrowserOn = params.watchmanBrowserEnabled ?? loadOpenLinksInWatchman();

  // Case 1: Social post creation when an external browser (e.g. Chrome) is already open/active
  // alongside Watchman — classic 2-asset ambiguity!
  if (SOCIAL_POST_INTENT_RE.test(clean) && activeBrowser) {
    const plat = detectSocialPlatformName(clean);
    const options: DisambiguationOption[] = [
      {
        letter: "A",
        label: `Open ${plat.siteUrl} in ${activeBrowser} and draft the post there`,
        keywords: [activeBrowser, "browser", "chrome", "brave", "safari", "draft"],
        clarifiedPrompt: `${clean}\n\n[User chose Option A: Draft and open this ${plat.display} post in ${activeBrowser} using computer_social_post with browser="${activeBrowser}" and platform="${plat.key}".]`,
      },
      {
        letter: "B",
        label: `Create the ${plat.display} post using Watchman (Watchman Browser / assistant)`,
        keywords: ["watchman", "inbuilt", "assistant", "built-in"],
        clarifiedPrompt: `${clean}\n\n[User chose Option B: Create this ${plat.display} post using Watchman Browser (browser="Watchman Browser", platform="${plat.key}") or Watchman's assistant connector.]`,
      },
      {
        letter: "C",
        label: `Write the ${plat.display} post text only and copy it to clipboard`,
        keywords: ["clipboard", "copy", "text only"],
        clarifiedPrompt: `${clean}\n\n[User chose Option C: Write the ${plat.display} post caption cleanly in chat and copy it to the clipboard using computer_clipboard_set without opening a browser.]`,
      },
    ];
    const question = `You have ${activeBrowser} open as well as Watchman. How would you like to create your ${plat.display} post?`;
    const pending: PendingDisambiguation = {
      id: `disambig-${Date.now().toString(36)}`,
      chatId: params.chatId,
      createdAt: Date.now(),
      originalRequest: clean,
      question,
      options,
    };
    setPendingDisambiguation(pending);
    return {
      reply: formatDisambiguationPrompt(question, options),
      pending,
    };
  }

  // Case 2: Generic "open <website>" when BOTH an external browser (Chrome/Brave/etc.) is active
  // AND Watchman Browser is enabled — ask Option A vs Option B instead of opening in the wrong one.
  const openSiteMatch =
    /^(?:please\s+)?(?:open|go\s+to|visit)\s+((?:https?:\/\/)?(?:x\.com|twitter\.com|linkedin\.com|youtube\.com|github\.com|reddit\.com|gmail\.com|[a-z0-9-]+\.(?:com|org|io|ai|dev|net))(?:\S*)?)[.!?]*$/i.exec(
      clean,
    );
  if (openSiteMatch && activeBrowser && watchmanBrowserOn) {
    const targetSite = openSiteMatch[1];
    const options: DisambiguationOption[] = [
      {
        letter: "A",
        label: `Open ${targetSite} in ${activeBrowser} (currently active)`,
        keywords: [activeBrowser, "chrome", "brave", "safari", "external"],
        clarifiedPrompt: `open ${targetSite} in ${activeBrowser}`,
      },
      {
        letter: "B",
        label: `Open ${targetSite} in Watchman Browser`,
        keywords: ["watchman", "inbuilt", "built-in"],
        clarifiedPrompt: `open ${targetSite} in Watchman Browser`,
      },
    ];
    const question = `Where should I open ${targetSite}?`;
    const pending: PendingDisambiguation = {
      id: `disambig-${Date.now().toString(36)}`,
      chatId: params.chatId,
      createdAt: Date.now(),
      originalRequest: clean,
      question,
      options,
    };
    setPendingDisambiguation(pending);
    return {
      reply: formatDisambiguationPrompt(question, options),
      pending,
    };
  }

  // Case 3: Ambiguous coding-session instruction ("tell the coding agent to...", "send to my coding session")
  // when >= 2 open coding sessions exist and user didn't name which project/session.
  const codingTargetMatch =
    /\b(?:tell|ask|send\s+to|message|update)\s+(?:the\s+|my\s+)?(?:coding\s+(?:agent|session)|coder|session)\b/i.test(
      clean,
    );
  if (codingTargetMatch) {
    const host = getCodingBridgeHost();
    const sessions = host ? host.listSessions() : [];
    if (sessions.length >= 2) {
      const lower = clean.toLowerCase();
      const alreadyNamed = sessions.some(
        (s) =>
          (s.project && lower.includes(s.project.toLowerCase())) ||
          (s.title && s.title.length >= 4 && lower.includes(s.title.toLowerCase())),
      );
      if (!alreadyNamed) {
        const letters: OptionLetter[] = ["A", "B", "C"];
        const top = sessions.slice(0, 3);
        const options: DisambiguationOption[] = top.map((s, idx) => ({
          letter: letters[idx],
          label: `${s.project || "Project"} — ${s.title}${s.busy ? " (busy)" : ""}`,
          keywords: [s.project, s.title].filter(Boolean),
          clarifiedPrompt: `${clean}\n\n[User chose Option ${letters[idx]}: Target coding session "${s.title}" (session_id="${s.id}", project="${s.project}").]`,
        }));
        const question = `You have ${sessions.length} open coding sessions. Which one should receive this?`;
        const pending: PendingDisambiguation = {
          id: `disambig-${Date.now().toString(36)}`,
          chatId: params.chatId,
          createdAt: Date.now(),
          originalRequest: clean,
          question,
          options,
        };
        setPendingDisambiguation(pending);
        return {
          reply: formatDisambiguationPrompt(question, options),
          pending,
        };
      }
    }
  }

  return null;
}
