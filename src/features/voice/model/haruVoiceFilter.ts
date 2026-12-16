// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Local Haru voice-input filter for Hands-Free auto-send.
 *
 * Prevents accidental phone calls or side conversations with someone in the room from
 * being auto-sent to the AI agent. Keeps suspicious/off-topic utterances inside the
 * composer input box so nothing is lost and the AI agent is never disturbed.
 *
 * 3-stage pipeline:
 *   1. 0 ms fast-allow: explicit assistant address ("Hey Uma", "Watchman"), Watchman voice
 *      commands, `incu` computer-use commands, short in-context confirmations ("yes", "do it").
 *   2. 0 ms fast-hold: unmistakable phone-call or room side-talk markers when unrelated to
 *      the last 3-4 user commands.
 *   3. Local Haru Mini-LLM (`/v1/memory/llm/chat/completions`, ~150 ms, 1.6 s timeout,
 *      fail-open): compares the draft against the last 3-4 user commands to tell genuine
 *      AI requests (including legitimate topic pivots) apart from phone calls / talking to others.
 */

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";
import { isComputerUseRequest } from "../../chat/model/incuClient";
import { loadPersonalPhrases } from "./personalPhrases";
import { extractBtwVoicePrefix, matchVoiceCommand } from "./voiceCommands";
import { loadVoicePreferences } from "./voicePreferences";
import { loadWakeIdentity, matchWakeWord } from "./wakeWord";
import { appLog } from "../../../shared/appLog";

const MAX_RECENT_USER_TURNS = 4;
const HARU_TIMEOUT_MS = 1_600;
const GLOBAL_SCOPE = "__global__";

const recentTurnsByScope = new Map<string, string[]>();

export type VoiceFilterReason =
  | "disabled"
  | "empty"
  | "direct_address"
  | "voice_command"
  | "computer_use"
  | "on_topic"
  | "new_ai_request"
  | "phone_call"
  | "side_conversation"
  | "fallback";

export type VoiceFilterSource =
  | "disabled"
  | "empty"
  | "fast_allow"
  | "fast_hold"
  | "lexical_overlap"
  | "haru"
  | "haru_fallback";

export interface VoiceFilterDecision {
  allow: boolean;
  reason: VoiceFilterReason;
  source: VoiceFilterSource;
  /** Short user-facing reason shown in the input-box hold banner when `allow === false`. */
  label?: string;
}

export interface HaruVoiceFilterOptions {
  scope?: string;
  /** Override recent user commands (mainly for tests or direct page history). */
  recentTurns?: readonly string[];
  /** Override preference check (mainly for tests). */
  enabled?: boolean;
  /** Optional seam for injecting a mock Haru classifier in tests. */
  classifyWithHaru?: (draft: string, recentTurns: readonly string[]) => Promise<HaruClassification | null>;
}

export interface HaruClassification {
  addressedToAi: boolean;
  reason: "on_topic" | "new_ai_request" | "phone_call" | "side_conversation";
}

function normalizeScope(scope?: string | null): string {
  const clean = (scope ?? "").trim();
  return clean || GLOBAL_SCOPE;
}

function pushToRing(key: string, clean: string): void {
  const list = recentTurnsByScope.get(key) ?? [];
  if (list[list.length - 1] === clean) return;
  list.push(clean);
  if (list.length > MAX_RECENT_USER_TURNS) {
    list.splice(0, list.length - MAX_RECENT_USER_TURNS);
  }
  recentTurnsByScope.set(key, list);
}

/** Records a sent user turn so Haru has the last 3-4 user commands for topic grounding. */
export function recordUserVoiceContext(text: string, scope?: string | null): void {
  const clean = text.trim().replace(/\s+/g, " ").slice(0, 280);
  if (!clean) return;
  const key = normalizeScope(scope);
  pushToRing(key, clean);
  if (key !== GLOBAL_SCOPE) {
    pushToRing(GLOBAL_SCOPE, clean);
  }
}

/** Returns up to the last 4 sent user turns for `scope` (falling back to global recent turns). */
export function getRecentUserVoiceContext(scope?: string | null): string[] {
  const key = normalizeScope(scope);
  const scoped = recentTurnsByScope.get(key);
  if (scoped && scoped.length > 0) return [...scoped];
  return [...(recentTurnsByScope.get(GLOBAL_SCOPE) ?? [])];
}

export function clearUserVoiceContext(scope?: string | null): void {
  if (!scope) {
    recentTurnsByScope.clear();
    return;
  }
  recentTurnsByScope.delete(normalizeScope(scope));
}

const DIRECT_AI_ADDRESS_RE =
  /^\s*(?:hey|hi|ok|okay|yo)?\s*(?:uma|ooma|watchman|haru|assistant|claude|codex|gemini)\b/i;

const SHORT_IN_CONTEXT_REPLY_RE =
  /^\s*(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|fine|good|great|thanks|thank you|go ahead|do it|fix it|run it|push it|ship it|build it|test it|try again|continue|proceed|looks good|sounds good|all good|that one|the first one|the second one|both|neither|correct|exactly|right)[.!?,]*\s*$/i;

const CLEAR_AI_WORK_RE =
  /\b(?:fix|build|compile|deploy|commit|push|pull|merge|refactor|debug|test|vitest|cargo|pytest|docker|ssh|vps|github|git|branch|pr|api|endpoint|server|database|sql|bug|error|crash|stack\s*trace|file|folder|code|function|component|css|html|rust|python|typescript|react|tauri|watchman|inmem|incu|haru|sonora|rustpotter|harbor|benchmark|summarize|explain|analyze|search|draft|write|generate|create|refactor)\b/i;

const PHONE_CALL_PATTERNS: readonly RegExp[] = [
  /^\s*(?:hello|hey|hi|haan|hanji)\s*[?,!.]+\s*(?:who(?:'s| is) this|yeah|yes|speaking|how are you|what(?:'s| is) up|bro|bhai|dude|man|mom|dad|honey|babe|baby|sir|ma'?am)\b/i,
  /\b(?:i(?:'ll| will) call you (?:back|later)|call (?:you|me) (?:back|later)|give me a call|on the phone|i(?:'m| am) on a call|hang up|pick up the phone|bad reception|can you hear me now|you(?:'re| are) breaking up|put you on speaker|missed your call|calling from)\b/i,
  /^\s*(?:hello\s*\?+|haan\s+bolo|haan\s+bhai|hello\s+speaking)\s*$/i,
];

const SIDE_CONVERSATION_PATTERNS: readonly RegExp[] = [
  /\b(?:hey\s+(?:mom|dad|honey|babe|baby|bro|bhai|man|dude|guys)|come here|close the door|lock the door|turn (?:on|off) the (?:light|lights|fan|ac|tv)|bring me|pass me|get me (?:some )?(?:water|coffee|tea|food)|what(?:'s| is) for (?:dinner|lunch|breakfast)|dinner is ready|lunch is ready|i(?:'m| am) coming in (?:a |five |ten )?minute|give me (?:a |five |ten )?minutes?|not now (?:please|i(?:'m| am))|talk to you later|see you (?:soon|later|tomorrow)|don't forget to buy|did you pick up)\b/i,
];

const STOP_WORDS = new Set([
  "this", "that", "with", "from", "have", "what", "when", "where", "which", "would",
  "could", "should", "about", "there", "their", "them", "they", "then", "than", "just",
  "like", "into", "over", "also", "more", "some", "very", "here", "make", "want", "need",
  "know", "think", "will", "your", "youre", "dont", "cant", "wont", "been", "were", "going",
]);

function extractTopicTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const words = text.toLowerCase().replace(/[^a-z0-9_./-]+/g, " ").split(/\s+/);
  for (const w of words) {
    if (w.length < 4 || STOP_WORDS.has(w)) continue;
    tokens.add(w);
  }
  return tokens;
}

function countTopicOverlap(draft: string, recentTurns: readonly string[]): number {
  if (recentTurns.length === 0) return 0;
  const draftTokens = extractTopicTokens(draft);
  if (draftTokens.size === 0) return 0;
  const historyTokens = new Set<string>();
  for (const turn of recentTurns.slice(-MAX_RECENT_USER_TURNS)) {
    for (const tok of extractTopicTokens(turn)) historyTokens.add(tok);
  }
  let hits = 0;
  for (const tok of draftTokens) {
    if (historyTokens.has(tok)) hits += 1;
  }
  return hits;
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

function labelForHoldReason(reason: "phone_call" | "side_conversation"): string {
  return reason === "phone_call"
    ? "Held — sounds like a phone call"
    : "Held — sounds like a side conversation";
}

function parseHaruJson(raw: string): HaruClassification | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const slice = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  try {
    const obj = JSON.parse(slice) as Record<string, unknown>;
    if (typeof obj.addressed_to_ai !== "boolean") return null;
    const rawReason = typeof obj.reason === "string" ? obj.reason.trim().toLowerCase() : "";
    const reason: HaruClassification["reason"] =
      rawReason === "phone_call" ||
      rawReason === "side_conversation" ||
      rawReason === "on_topic" ||
      rawReason === "new_ai_request"
        ? rawReason
        : obj.addressed_to_ai
          ? "on_topic"
          : "side_conversation";
    return { addressedToAi: obj.addressed_to_ai, reason };
  } catch {
    return null;
  }
}

async function defaultClassifyWithHaru(
  draft: string,
  recentTurns: readonly string[],
): Promise<HaruClassification | null> {
  const historyLines =
    recentTurns.length > 0
      ? recentTurns
          .slice(-MAX_RECENT_USER_TURNS)
          .map((t, i) => `${i + 1}. ${t}`)
          .join("\n")
      : "(none yet)";

  const system = [
    "You filter hands-free microphone input for a desktop AI assistant.",
    "Decide if NEW_VOICE_INPUT is spoken TO the AI assistant (either continuing the recent commands OR starting a legitimate new AI/coding/computer request) vs a PHONE CALL, talking to ANOTHER PERSON in the room, or unrelated room chatter.",
    "Be conservative about blocking: if it could plausibly be a real request for the AI, set addressed_to_ai=true.",
    "If it is clearly a phone call or talking to someone else in the room, set addressed_to_ai=false.",
    'Reply ONLY with JSON: {"addressed_to_ai":true|false,"reason":"on_topic"|"new_ai_request"|"phone_call"|"side_conversation"}',
  ].join(" ");

  const user = `RECENT_USER_COMMANDS:\n${historyLines}\n\nNEW_VOICE_INPUT:\n${draft}`;

  try {
    const response = await fetchEngine(ENGINE_API.llm.chatCompletions, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: 48,
        stream: false,
      }),
      timeoutMs: HARU_TIMEOUT_MS,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      text?: string;
    };
    const content = data?.choices?.[0]?.message?.content ?? data?.text ?? "";
    return parseHaruJson(content);
  } catch {
    return null;
  }
}

/**
 * Decides whether a hands-free dictated draft should auto-send to the AI agent (`allow: true`)
 * or stay held in the input box (`allow: false`) because it looks like a phone call or
 * side conversation with someone else.
 */
export async function evaluateVoiceInputForAutoSend(
  draft: string,
  options?: HaruVoiceFilterOptions,
): Promise<VoiceFilterDecision> {
  const enabled = options?.enabled ?? loadVoicePreferences().haruVoiceFilter;
  if (!enabled) {
    return { allow: true, reason: "disabled", source: "disabled" };
  }

  const clean = draft.trim();
  if (!clean) {
    return { allow: true, reason: "empty", source: "empty" };
  }

  // Stage 1: 0 ms fast-allow for direct assistant address, voice commands, and computer-use actions.
  const wakeId = loadWakeIdentity();
  if (
    DIRECT_AI_ADDRESS_RE.test(clean) ||
    Boolean(matchWakeWord(clean, { ...wakeId, mode: "standby" }))
  ) {
    return { allow: true, reason: "direct_address", source: "fast_allow" };
  }

  if (matchVoiceCommand(clean, loadPersonalPhrases()) || extractBtwVoicePrefix(clean)) {
    return { allow: true, reason: "voice_command", source: "fast_allow" };
  }

  if (isComputerUseRequest(clean)) {
    return { allow: true, reason: "computer_use", source: "fast_allow" };
  }

  const recentTurns = options?.recentTurns
    ? [...options.recentTurns].slice(-MAX_RECENT_USER_TURNS)
    : getRecentUserVoiceContext(options?.scope);

  if (recentTurns.length > 0 && SHORT_IN_CONTEXT_REPLY_RE.test(clean)) {
    return { allow: true, reason: "on_topic", source: "fast_allow" };
  }

  const overlap = countTopicOverlap(clean, recentTurns);
  const hasPhoneCue = matchesAny(clean, PHONE_CALL_PATTERNS);
  const hasSideCue = matchesAny(clean, SIDE_CONVERSATION_PATTERNS);
  const hasAiWorkCue = CLEAR_AI_WORK_RE.test(clean);

  // Stage 2: 0 ms fast-hold for unmistakable phone calls or room side-conversations
  // when completely unrelated to the last 3-4 commands and carrying no AI/work keywords.
  if ((hasPhoneCue || hasSideCue) && overlap === 0 && !hasAiWorkCue) {
    const reason = hasPhoneCue ? "phone_call" : "side_conversation";
    appLog("voice.haru_held", `source=fast_hold reason=${reason} chars=${clean.length}`);
    return {
      allow: false,
      reason,
      source: "fast_hold",
      label: labelForHoldReason(reason),
    };
  }

  // Strong lexical topic match with the last 3-4 turns (and no phone/side cue): 0 ms allow.
  if (overlap >= 2 && !hasPhoneCue && !hasSideCue) {
    return { allow: true, reason: "on_topic", source: "lexical_overlap" };
  }

  // Clear AI/technical request with no phone/side cue: 0 ms allow (never add latency to normal commands).
  if (hasAiWorkCue && !hasPhoneCue && !hasSideCue) {
    return { allow: true, reason: "new_ai_request", source: "fast_allow" };
  }

  // Stage 3: Ambiguous utterance (neither clearly on-topic nor obviously an AI command) ->
  // ask local Haru Mini-LLM with the last 3-4 user turns (fast ~150 ms, 1.6 s timeout, fail-open).
  const classifier = options?.classifyWithHaru ?? defaultClassifyWithHaru;
  const verdict = await classifier(clean, recentTurns).catch(() => null);
  if (!verdict) {
    return { allow: true, reason: "fallback", source: "haru_fallback" };
  }

  if (verdict.addressedToAi) {
    return { allow: true, reason: verdict.reason, source: "haru" };
  }

  const holdReason = verdict.reason === "phone_call" ? "phone_call" : "side_conversation";
  appLog("voice.haru_held", `source=haru reason=${holdReason} chars=${clean.length}`);
  return {
    allow: false,
    reason: holdReason,
    source: "haru",
    label: labelForHoldReason(holdReason),
  };
}
