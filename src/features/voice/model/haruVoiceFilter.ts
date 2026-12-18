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
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import {
  pickBackgroundText,
  pickTextHarness,
  titleFallbackTarget,
} from "../../../integrations/harness/core/textHarness";
import { isWatchmanOperatorVoiceCommand } from "../../agent-app/model/watchmanOperatorBridge";
import { isComputerUseRequest } from "../../chat/model/incuClient";
import { detectPersonalToolNeeds, isDocumentDraftRequest } from "../../chat/model/personalTools";
import {
  isGestureToggleVoicePhrase,
  isSpatialHudOpen,
  isSpatialHudOpenVoicePhrase,
} from "../../spatial/model/spatialHudCatalog";
import { isSpatialTourStartPhrase } from "../../spatial/model/spatialVoiceTour";
import { loadPersonalPhrases } from "./personalPhrases";
import { extractBtwVoicePrefix, matchVoiceCommand } from "./voiceCommands";
import { loadVoicePreferences } from "./voicePreferences";
import { loadWakeIdentity, matchWakeWord } from "./wakeWord";
import { appLog } from "../../../shared/appLog";

const MAX_RECENT_USER_TURNS = 4;
const HARU_TIMEOUT_MS = 2_400;
const GLOBAL_SCOPE = "__global__";

const recentTurnsByScope = new Map<string, string[]>();

export type VoiceFilterReason =
  | "disabled"
  | "empty"
  | "invalid_audio"
  | "gaze_away"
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
  | "invalid_audio_gate"
  | "gaze_guard"
  | "fast_allow"
  | "fast_hold"
  | "lexical_overlap"
  | "haru"
  | "haru_fallback";

export interface SemanticEndOfTurnAssessment {
  complete: boolean;
  /** Extra wait in milliseconds before auto-sending when the utterance looks unfinished. */
  holdMs: number;
  reason:
    | "complete"
    | "empty"
    | "trailing_conjunction"
    | "trailing_preposition"
    | "trailing_article"
    | "open_clause";
}

export interface UserGazePresence {
  facePresent: boolean;
  /** Absolute normalized yaw (`0` = straight at screen; `>= 0.42` = sharply turned away). */
  yawAbs: number;
  lookingAtScreen: boolean;
  updatedAtMs: number;
}

const GAZE_AWAY_YAW_THRESHOLD = 0.42;
const GAZE_STALE_MS = 6_000;

let latestGazePresence: UserGazePresence | null = null;

/** Updates the shared FaceLandmarker gaze signal (0 extra CPU; fed by active camera trackers). */
export function updateUserGazePresence(
  input: { facePresent: boolean; yawAbs: number } | null,
  nowMs = Date.now(),
): void {
  if (!input) {
    latestGazePresence = null;
    return;
  }
  const yawAbs = Number.isFinite(input.yawAbs) ? Math.abs(input.yawAbs) : 0;
  latestGazePresence = {
    facePresent: input.facePresent,
    yawAbs,
    lookingAtScreen: input.facePresent && yawAbs < GAZE_AWAY_YAW_THRESHOLD,
    updatedAtMs: nowMs,
  };
}

/** Returns fresh gaze presence (`null` if camera is off or signal is stale > 6s). */
export function getUserGazePresence(nowMs = Date.now()): UserGazePresence | null {
  if (!latestGazePresence) return null;
  if (nowMs - latestGazePresence.updatedAtMs > GAZE_STALE_MS) return null;
  return latestGazePresence;
}

const AMBIENT_NOISE_EXACT = new Set([
  "the",
  "a",
  "an",
  "i",
  "i am",
  "im",
  "you",
  "it",
  "to",
  "of",
  "in",
  "on",
  "at",
  "is",
  "are",
  "was",
  "and",
  "or",
  "but",
  "so",
  "uh",
  "um",
  "umm",
  "uhh",
  "hmm",
  "hm",
  "mm",
  "oh",
  "ah",
  "eh",
  "huh",
  "well",
  "like",
  "just",
  "that",
  "this",
  "there",
  "here",
  "hey",
  "hi",
]);

const STT_HALLUCINATION_RE =
  /^\s*(?:thank\s+you(?:\s+very\s+much)?\s+for\s+watching|thanks\s+for\s+watching|please\s+subscribe|subscribe\s+to\s+(?:my|our)\s+channel|subtitles?\s+by\b|captioned\s+by\b|mbc\s+news|amara\.org|\[.*\]|\(.*\)|♪+)[.!?\s]*$/i;

/**
 * Doppio Invalid-Audio Gate: detects obvious ambient STT noise hallucinations ("The.", "I.", "I am.",
 * "Uh.", "Thank you for watching.", repeated noise tokens, or pure punctuation) while NEVER
 * blocking real user answers ("yes", "yeah", "no", "ok", "stop", "pass", "back", "x", "open").
 */
export function isInvalidAmbientUtterance(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (STT_HALLUCINATION_RE.test(trimmed)) return true;
  const cleaned = trimmed
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return true;
  if (AMBIENT_NOISE_EXACT.has(cleaned)) return true;
  // Repeated identical noise tokens like "the the" or "uh uh"
  const words = cleaned.split(" ");
  if (words.length >= 2 && words.every((w) => w === words[0] && AMBIENT_NOISE_EXACT.has(w))) {
    return true;
  }
  return false;
}

const TRAILING_CONJUNCTION_RE = /\b(?:and|or|but|so|because|while|although|though|unless|until|then|plus)\s*$/i;
const TRAILING_PREPOSITION_RE = /\b(?:to|for|with|about|from|into|onto|in|on|at|by|of|under|over|between|like|search\s+for|look\s+up)\s*$/i;
const TRAILING_ARTICLE_RE = /\b(?:the|a|an|my|your|our|this|that|these|those|some|any)\s*$/i;
const OPEN_CLAUSE_RE = /^(?:(?:can|could|would|will)\s+you(?:\s+please)?|please|hey\s+uma|uma|i\s+want\s+to|i\s+need\s+to|let\s+me|let'?s|tell\s+me|show\s+me|open\s+the)\s*$/i;

/**
 * Doppio Semantic End-of-Turn checker: estimates whether a hands-free spoken draft is
 * syntactically complete or mid-thought so Watchman waits an extra beat instead of cutting
 * off the user mid-sentence ("open chrome and...", "search for...").
 */
export function assessSemanticEndOfTurn(draft: string): SemanticEndOfTurnAssessment {
  const trimmed = draft.trim();
  if (!trimmed) return { complete: true, holdMs: 0, reason: "empty" };
  // Explicit sentence-ending punctuation (? or !) signals completion unless followed by trailing connector
  const withoutTrailingComma = trimmed.replace(/[,;:\-–—]+$/g, "").trim();
  const hadCommaPause = withoutTrailingComma.length !== trimmed.length;
  const stripped = withoutTrailingComma.replace(/[.!?]+$/g, "").trim();
  if (!stripped) return { complete: true, holdMs: 0, reason: "empty" };

  if (OPEN_CLAUSE_RE.test(stripped)) {
    return { complete: false, holdMs: 1_200, reason: "open_clause" };
  }
  if (TRAILING_CONJUNCTION_RE.test(stripped)) {
    return { complete: false, holdMs: 1_100, reason: "trailing_conjunction" };
  }
  if (TRAILING_PREPOSITION_RE.test(stripped)) {
    return { complete: false, holdMs: 1_000, reason: "trailing_preposition" };
  }
  if (TRAILING_ARTICLE_RE.test(stripped)) {
    return { complete: false, holdMs: 950, reason: "trailing_article" };
  }
  if (hadCommaPause) {
    return { complete: false, holdMs: 800, reason: "open_clause" };
  }
  return { complete: true, holdMs: 0, reason: "complete" };
}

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
  /** Optional gaze presence override (defaults to live shared FaceLandmarker gaze when camera is active). */
  gazePresence?: UserGazePresence | null;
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

/**
 * Seeds the recent-turn ring buffer from an existing chat or coding session's last 3-4 user
 * messages so Haru immediately knows the active topic right after opening or switching chats.
 */
export function seedUserVoiceContext(turns: readonly string[], scope?: string | null): void {
  const cleaned = turns
    .map((t) => t.trim().replace(/\s+/g, " ").slice(0, 280))
    .filter(Boolean)
    .slice(-MAX_RECENT_USER_TURNS);
  if (cleaned.length === 0) return;
  const key = normalizeScope(scope);
  recentTurnsByScope.set(key, cleaned);
  if (key !== GLOBAL_SCOPE && (recentTurnsByScope.get(GLOBAL_SCOPE)?.length ?? 0) === 0) {
    recentTurnsByScope.set(GLOBAL_SCOPE, [...cleaned]);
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
  /^\s*(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|fine|good|great|thanks|thank you|go ahead|do it|fix it|run it|push it|ship it|build it|test it|try again|continue|proceed|looks good|sounds good|all good|that one|the first one|the second one|both|neither|correct|exactly|right|option\s+[a-d]|open\s+[a-d]|play\s+[a-d])[.!?,]*\s*$/i;

const CLEAR_AI_WORK_RE =
  /\b(?:fix|build|compile|deploy|commit|push|pull|merge|refactor|debug|test|vitest|cargo|pytest|docker|ssh|vps|github|git|branch|pr|api|endpoint|server|database|sql|bug|error|crash|stack\s*trace|file|folder|code|function|component|css|html|rust|python|typescript|react|tauri|watchman|inmem|incu|haru|sonora|rustpotter|harbor|benchmark|summarize|explain|analyze|search|draft|write|generate|create|orchestrator|session|whiteboard|memory\s+graph|inveda|codex|coddex|kodex|codecs|chatgpt|chat\s*gpt|chpt|gpt|openai|claude|claud|gemini|antigravity|agy|copilot|grok|gork|grokk|groq|xai|incode|cursor|opencode|hermes|manthan|openrouter|deepseek|qwen|kimi|glm|minimax|ollama|opus|sonnet|haiku|sol|astra|tera|luna|neon|hydrogen|carbon|operator|worktree|automation|model|account)\b/i;

const EXPLICIT_AI_REQUEST_RE =
  /^\s*(?:(?:also|then|now|next|please)\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell|show|explain|help|give|find|search|check|open|close|play|watch|list|compare|translate|calculate|define|write|summarize|draft|fix|build|run|make|create|read|look\s+up|send|schedule|remind)|(?:what|who|when|why|how|which)(?:'s|’s)?\s+(?:is|are|was|were|do|does|did|can|could|should|would|up|new|happening|going|the|my|our|your|this|that|update|updates|status|news|weather|time|date|price)\b|(?:what's|what’s|whats|who's|how's|where's|when's)\b|(?:any\s+updates?|give\s+me\s+(?:an?\s+)?update|status\s+update|latest\s+update)\b|(?:tell|show|give|help)\s+me\b|(?:explain|summarize|compare|translate|calculate|define|list|check|find|search|look\s+up|remind\s+me|schedule|weather|news|price\s+of|stock\s+of|option\s+[a-d]|open\s+[a-d]|play\s+[a-d])\b)/i;

const PHONE_CALL_PATTERNS: readonly RegExp[] = [
  /^\s*(?:hello|hey|hi|haan|hanji|ji|bolo)\s*[?,!.]+\s*(?:who(?:'s| is) this|yeah|yes|speaking|how are you|what(?:'s| is) up|bro|bhai|dude|man|mom|dad|honey|babe|baby|sir|ma'?am|bolo|kya\s+hua|kahan\s+ho|sun|suno)\b/i,
  /^\s*(?:haan|hanji)\s+(?:bhai|bro|bolo|kya\s+hua|kahan\s+ho|sun|suno)\b/i,
  /\b(?:i(?:'ll| will) call you (?:back|later)|call (?:you|me) (?:back|later|when)|give me a call|on the phone|i(?:'m| am) on (?:a |the )?(?:phone|call)|hang up|pick up the phone|bad reception|can you hear me(?: now)?|you(?:'re| are) breaking up|put you on speaker|missed your call|calling from|call karta|call karunga|phone pe|abhi call|baad mein (?:baat|call)|network nahi|awaaz nahi)\b/i,
  /^\s*(?:hello\s*\?+|haan\s+bolo|haan\s+bhai|hello\s+speaking|haan\s+ji|haan\s+haan|hello\s+hello|are\s+you\s+there)\s*[.!?]*$/i,
  /\b(?:on my way|almost there|where are you(?: right now)?|when are you coming|reach(?:ed)? (?:home|there)|text me|ping me|whatsapp me|send me (?:the |your )?(?:location|address|number)|talk to you later|catch you later|gotta go|have to go|keep in touch)\b/i,
];

const SIDE_CONVERSATION_PATTERNS: readonly RegExp[] = [
  /\b(?:hey\s+(?:mom|dad|honey|babe|baby|bro|bhai|man|dude|guys|yaar|dost)|come here|close the door|lock the door|turn (?:on|off) the (?:light|lights|fan|ac|tv)|bring me|pass me|get me (?:some )?(?:water|coffee|tea|food)|what(?:'s| is) for (?:dinner|lunch|breakfast)|dinner is ready|lunch is ready|i(?:'m| am) coming in (?:a |five |ten )?minute|give me (?:a |five |ten )?minutes?|not now (?:please|i(?:'m| am))|see you (?:soon|later|tomorrow)|don't forget to buy|did you pick up|did you eat|khana|paani|chai|ek\s+minute|abhi\s+aata|theek\s+hai\s+bhai|accha\s+theek\s+hai|chalo\s+theek|baad\s+mein|ruk\s+ja|ruko|sun\s+na|kya\s+kar\s+rahe)\b/i,
  /^\s*(?:yeah\s+yeah|uh\s*huh|mm\s*hmm|hm+|ok\s+ok|okay\s+okay|alright\s+alright|bye\s+bye|ok\s+bye|okay\s+bye|haan\s+theek\s+hai|accha\s+accha|theek\s+hai)\b/i,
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
    // Resilient fallback when a tiny local Haru model emits plain key/value text instead of strict JSON.
    const lower = trimmed.toLowerCase();
    if (/\bphone[_\s]?call\b/.test(lower) || /"addressed_to_ai"\s*:\s*false/.test(lower)) {
      return {
        addressedToAi: false,
        reason: /\bphone[_\s]?call\b/.test(lower) ? "phone_call" : "side_conversation",
      };
    }
    if (/\bside[_\s]?conversation\b/.test(lower)) {
      return { addressedToAi: false, reason: "side_conversation" };
    }
    if (/"addressed_to_ai"\s*:\s*true/.test(lower)) {
      return {
        addressedToAi: true,
        reason: /\bnew[_\s]?ai[_\s]?request\b/.test(lower) ? "new_ai_request" : "on_topic",
      };
    }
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
    "You strictly filter hands-free microphone input for Watchman (a desktop AI assistant with Computer Use, Watchman Operator, model/account switching, coding sessions, notes/pages, whiteboard, memory graph, browser, email, calendar, weather, and live research tools).",
    "Set addressed_to_ai=true if NEW_VOICE_INPUT continues RECENT_USER_COMMANDS OR is a direct question, coding instruction, tool call, model/account switch (e.g. Codex/GPT/ChatGPT/Claude/Gemini/Antigravity), app/browser/desktop action, or personal-tool query (weather/email/calendar/news/notes/projects).",
    "Set addressed_to_ai=false ONLY when NEW_VOICE_INPUT has NO match with RECENT_USER_COMMANDS and clearly sounds like a phone call, talking to another person in the room, personal errands, or background TV/human chatter.",
    "When in doubt on off-topic human conversation, prefer addressed_to_ai=false (the user can always click Send anyway).",
    'Reply ONLY with JSON: {"addressed_to_ai":true|false,"reason":"on_topic"|"new_ai_request"|"phone_call"|"side_conversation"}',
  ].join(" ");

  const user = `RECENT_USER_COMMANDS:\n${historyLines}\n\nNEW_VOICE_INPUT:\n${draft}`;

  // 1. Optional local Incord Mini — ONLY call when actually available on this computer (never waste
  //    timeout seconds probing a 10 GB local model on an 8 GB Mac!).
  if (isHarnessAvailable("local")) {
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
      if (response.ok) {
        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          text?: string;
        };
        const content = data?.choices?.[0]?.message?.content ?? data?.text ?? "";
        const parsed = parseHaruJson(content);
        if (parsed) return parsed;
      }
    } catch {
      // Fall through to any available background provider model below.
    }
  }

  // 2. Any available background model / provider account (Settings › Background model or active CLI's
  //    cheapest fast model: Antigravity / Codex / Claude / Incode — Mini LM is strictly optional!).
  //    Cap at 1 provider with a tight 1.8 s budget so the send timer NEVER stalls for 7+ seconds!
  const bg = pickBackgroundText();
  const leadHarness = bg?.harness ?? pickTextHarness();
  const target = bg ?? (leadHarness ? titleFallbackTarget(leadHarness) : null);
  if (!target) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1_800);
  try {
    const reply = await runHarnessTextPrompt({
      harness: target.harness,
      cwd: ".",
      prompt: `${system}\n\n${user}`,
      model: target.model,
      modelSettings: target.modelSettings,
      signal: ctrl.signal,
    });
    const parsed = parseHaruJson(reply);
    if (parsed) {
      appLog(
        "voice.haru_bg",
        `harness=${target.harness} model=${target.model ?? "quick"} allow=${parsed.addressedToAi} reason=${parsed.reason}`,
      );
      return parsed;
    }
    appLog("voice.haru_bg_unparsed", `harness=${target.harness} chars=${reply.length}`);
  } catch (err) {
    appLog("voice.haru_bg_err", `harness=${target.harness} err=${String(err).slice(0, 120)}`);
  } finally {
    clearTimeout(timer);
  }
  return null;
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

  // Stage 0A: Invalid-audio / ambient STT hallucination gate ("The.", "I.", "I am.", "Uh.", "Thank you for watching.").
  if (isInvalidAmbientUtterance(clean)) {
    appLog("voice.haru_held", `source=invalid_audio_gate chars=${clean.length}`);
    return {
      allow: false,
      reason: "invalid_audio",
      source: "invalid_audio_gate",
      label: "Ignored — ambient noise",
    };
  }

  if (
    isSpatialHudOpen() ||
    isSpatialHudOpenVoicePhrase(clean) ||
    isGestureToggleVoicePhrase(clean) ||
    isSpatialTourStartPhrase(clean)
  ) {
    return { allow: true, reason: "voice_command", source: "fast_allow" };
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

  // Stage 1B: Watchman Operator + Computer Use + Live Personal Tools ALWAYS fast-allow in 0 ms!
  // Haru shares Watchman's real tool registries directly so switching models ("change model to codex",
  // "switch to chatgpt"), opening apps/pages, checking weather/calendar/email/github/coding/research,
  // or drafting documents are NEVER blocked as irrelevant side conversation!
  if (isComputerUseRequest(clean) || isWatchmanOperatorVoiceCommand(clean)) {
    return { allow: true, reason: "computer_use", source: "fast_allow" };
  }

  const toolNeeds = detectPersonalToolNeeds(clean);
  const hasActiveToolRequest =
    toolNeeds.weather ||
    toolNeeds.calendar ||
    toolNeeds.email ||
    toolNeeds.whatsapp ||
    toolNeeds.github ||
    toolNeeds.social ||
    toolNeeds.connectors ||
    toolNeeds.feed ||
    toolNeeds.research ||
    toolNeeds.interests ||
    toolNeeds.mediaSharing ||
    toolNeeds.coding ||
    isDocumentDraftRequest(clean);

  // Stage 0C: Gaze / Phone-Call Presence Guard (only active when camera FaceLandmarker already has a fresh reading).
  // If user is clearly turned away from the screen (talking on mobile / to someone beside them) and did NOT
  // explicitly address Uma or issue a voice/tool command, hold safely in the composer instead of disturbing the AI!
  const gaze = options?.gazePresence !== undefined ? options.gazePresence : getUserGazePresence();
  if (gaze && gaze.facePresent && !gaze.lookingAtScreen && !hasActiveToolRequest) {
    appLog("voice.haru_held", `source=gaze_guard yaw=${gaze.yawAbs.toFixed(2)} chars=${clean.length}`);
    return {
      allow: false,
      reason: "gaze_away",
      source: "gaze_guard",
      label: "Held — looked away from screen (not sent)",
    };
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
  const hasExplicitAiRequest = EXPLICIT_AI_REQUEST_RE.test(clean);

  if (hasActiveToolRequest && !hasPhoneCue && !hasSideCue) {
    return { allow: true, reason: "new_ai_request", source: "fast_allow" };
  }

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
  // ask local Haru Mini-LLM with the last 3-4 user turns (fast ~150 ms, 2.4 s timeout).
  const classifier = options?.classifyWithHaru ?? defaultClassifyWithHaru;
  const verdict = await classifier(clean, recentTurns).catch(() => null);
  if (!verdict) {
    // When Haru is offline (e.g. 8 GB Mac without local 10 GB Mini-LLM):
    // - Always allow if there is topic overlap OR an explicit AI question/request (`what's update`, etc.)
    // - On a brand-new empty chat (`recentTurns.length === 0`), allow normal multi-word questions/starters
    //   that have zero phone/side cues (never falsely claim "unrelated to recent chat" when there is no chat!).
    // - Still hold unrelated room chatter when there IS an active chat topic (`recentTurns.length > 0`).
    const wordCount = clean.split(/\s+/).filter(Boolean).length;
    const isFreshChatStarter = recentTurns.length === 0 && (wordCount >= 2 || clean.endsWith("?"));
    if (!hasPhoneCue && !hasSideCue && (overlap >= 1 || hasExplicitAiRequest || isFreshChatStarter)) {
      return { allow: true, reason: "fallback", source: "haru_fallback" };
    }
    const holdReason = hasPhoneCue ? "phone_call" : "side_conversation";
    appLog(
      "voice.haru_held",
      `source=haru_fallback reason=${holdReason} overlap=${overlap} chars=${clean.length}`,
    );
    return {
      allow: false,
      reason: holdReason,
      source: "haru_fallback",
      label:
        recentTurns.length > 0
          ? "Held — unrelated to recent chat (not sent)"
          : labelForHoldReason(holdReason),
    };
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
