// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * One chat reply, start to finish, apart from the page that shows it: the
 * files read, the memory recalled, Research or the reader's web searches, the
 * picked model's answer, and what the reply used. No React here: the page
 * (`ui/ChatPage.tsx` `send`) owns the stored chat and passes what it shows
 * through [`ReplyHooks`].
 *
 * Calls: `chatFiles.ts` readChatFiles, `chatMemory.ts` recall, `research/`,
 * `webTool.ts` searches, `integrations/harness/core/registry.ts`
 * runHarnessTextPrompt, `chatPrompt.ts` buildChatPrompt / plainChatTurns.
 * Sibling: a coding session's turn (`features/sessions`), which runs its own
 * research through the proxy (`memory/model/proxyResearch.ts` proxyResearchForTurn).
 */
import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { localMaxPromptTokens, localModelLoaded } from "../../../integrations/harness/providers/local/localText";
import { readTextFile } from "../../../platform/tauri/fs";
import { readUnreadAttachments } from "../../sessions/model/attachments";
import { findModel, nativeModelId } from "../../sessions/model/models";
import { HARNESS_TITLE, type Attachment, type TurnMetrics, type TurnMetricsPart } from "../../sessions/model/session";
import { loadChatAgentTools } from "../../settings/model/settings";
import { interestHeadlines, loadMcpSources } from "../../plugins/model/mcpSources";
import { loadProfile, profileBlock, profileSnapshot } from "../../profile/model/userProfile";
import { queryScopedDna } from "./assistantModes";
import { buildProfileTokenMap, detokenizeLocal, detokenizeStreamingText, tokenizeForCloud } from "../../profile/model/privacyVault";
import { ENGINE_TIMEOUT_MS } from "../../memory/model/memoryEngine";
import { sessionTopicId } from "../../memory/model/topicMemory";
import { chatRequestBlock } from "./chatRequestRead";
import { reasonText } from "../../notifications/model/errorNotices";
import { readChatFiles, type ReadChatFiles } from "./chatFiles";
import { recallAcross, recallChatMemory } from "./chatMemory";
import { STOPPED_MARK, buildChatPrompt, plainChatTurns, recentHistory } from "./chatPrompt";
import type { ChatScope } from "./chatScope";
import type { ChatHarness, ChatMessage, ChatThread } from "./chatStore";
import { appLog } from "../../../shared/appLog";
import {
  NEWS_HINT,
  lookupChatNews,
  newsFailureNotice,
  newsFailureReply,
  newsHeadlinesReply,
  newsPromptBlock,
  newsTopic,
} from "./chatNews";
import { NO_NEW_ANSWER, cleanLocalReply, localCannot } from "./localReply";
import { chatNewsTools, chatToolPlan } from "./chatTools";
import { chatTopicMemory } from "./chatTopics";
import {
  MetricsMeter,
  READER_NOTE,
  modelPart,
  readingSavings,
  researchParts,
  type ChatAiTrace,
  type ChatUsage,
} from "./chatUsage";
import { chatWorkspaceDir } from "./chatWorkspace";
import {
  nextChatFallbackAccountId,
  resolveChatProviderAccountId,
  shouldRetryChatOnSiblingAccount,
} from "./chatAccount";
import { findingsBlock, research, type ResearchProgress, type ResearchUsage } from "./research";
import { loadResearchSettings } from "./research/researchSettings";
import { LOCAL_READER_NAME, localWebReader, newTally, webReaderAvailable, type ReadTally } from "./webReader";
import { WEB_TOOL_RULES, mayBeSearchRequest, runSearches, searchRequests } from "./webTool";
import { extractWhiteboardCalls, runWhiteboardCalls, shouldAutoWhiteboard } from "./whiteboardApi";
import { judgeChatReply, recordReplyJudgeTurn, SELF_CORRECT_MESSAGE } from "./replyQualityJudge";
import { recordAutoTaskBenchmark } from "../../settings/model/modelUserBenchmark";
import {
  extractDocumentTitleFromPromptOrBody,
  extractWatchmanActionCalls,
  extractWatchmanLiveToolCalls,
  fetchPersonalContextWithData,
  isDocumentDraftRequest,
  mayBeWatchmanToolCall,
  runWatchmanActionCalls,
  runWatchmanLiveToolCalls,
  syncChatDetectedRelationshipAndMedia,
} from "./personalTools";
import { createExplainerPageViaOperator } from "../../agent-app/model/watchmanOperatorBridge";
import { buildChatVisualsFromTurn, type ChatVisualPayload } from "./chatCardsData";
import { buildProactiveUmaTopicContext } from "./umaLearning";
import {
  COMPUTER_USE_QUIET_MODE_RULE,
  consumePrewarmedUmaTopic,
  stripDnaCuriosityForComputerUse,
} from "./haruQueuePrewarm";
import {
  formatIncuSessionBlock,
  getIncuSession,
  isComputerUseRequest,
  isIncuSessionActive,
  tryFastIncuPlan,
} from "./incuClient";
import {
  OPTION_DISAMBIGUATION_PROMPT_RULE,
  detectAndStoreAmbiguousRequest,
  resolveOptionDisambiguationReply,
  tryOpenWatchmanSessionByVoice,
} from "./optionDisambiguation";
import {
  parseVisualAppBrowseIntent,
  runVisualAppBrowseAndOfferOptions,
} from "./visualScreenOptions";
import {
  incuTaskQueue,
  splitCompoundIncuTasks,
  tryHandleIncuQueueCommand,
} from "./incuTaskQueue";
import { computerUseVision, getComputerUseSpatialGroundingBlock } from "./computerUseVision";
import { buildScopedAppNotesPrompt } from "./appNotes";
import { normalizeAccentText } from "./accentNormalizer";
import { findMatchingCardAudio, isPlayCardSummaryRequest, toggleCardAudioPlayback } from "./cardAudio";
import type { LiveSystemContext } from "./inagentClient";
import type { ExplainMeta } from "../../explain/model/explainTool";

export const REPLY_TIMEOUT_MS = 180_000;

/** One line of a failure, as the log keeps it: no line breaks, bounded. */
const oneLine = (text: string, max = 400) => text.replace(/\s+/g, " ").trim().slice(0, max);

/**
 * What the owner reads when a chat reply fails, in plain words, never the bare error: which CLI, why, and what to
 * check. A reply the CLI never answered (nothing in the log before, the owner, 2026-11-20: Codex and agy "do
 * nothing" on the Chat page) is said as that. Called by `ChatPage.tsx` send.
 */
export function chatFailure(harness: ChatHarness, reason: unknown): { title: string; detail: string } {
  const name = HARNESS_TITLE[harness];
  const why = oneLine(reasonText(reason)) || "no reason was given";
  const notFound = /not found|isn't available|is not connected|unavailable/i.test(why);
  const timedOut = /timed out|did not answer/i.test(why);
  const advice = notFound
    ? `Install ${name} (Settings › Providers shows where), then try again.`
    : timedOut
      ? `${name} did not answer in time. Check that it is signed in (Settings › Providers), then try again.`
      : `Check that ${name} is installed and signed in (Settings › Providers), then try again.`;
  return { title: `${name} couldn't answer`, detail: `${why}\n${advice}` };
}

/** `chat.<cli> error=…` in watchman.log: a chat failure is never silent (the owner, 2026-11-20). */
export function logChatFailure(harness: ChatHarness, reason: unknown): void {
  appLog(`chat.${harness}`, `error=${oneLine(reasonText(reason))}`);
}
/** How much of the conversation the research planner sees. */
const RESEARCH_CONTEXT_CHARS = 4_000;

/** What the page is told while a reply runs; `thing` names the notice card. */
export interface ReplyHooks {
  /** The reply's text so far, shown as it streams. */
  onText: (text: string) => void;
  onProgress: (progress: ResearchProgress | null) => void;
  /** An `info` card: not a failure. */
  notice: (thing: string, title: string, detail?: string) => void;
  /** An error card. */
  fail: (thing: string, title: string, detail: string) => void;
  /** The agent explained with the engine's `explain` tool: its call's id and sentences, for the reply's card. */
  onExplain?: (id: string, explain: ExplainMeta) => void;
}

/** What one reply has used so far; kept by the page so a stopped reply still reports it. */
export interface ReplyTurn {
  /** The answer's text as streamed, for a reply stopped or failed part way. */
  streamed: string;
  parts: TurnMetricsPart[];
  /** What the web reader read for a plain reply. */
  webRead: ReadTally;
  researchUsage?: ResearchUsage;
  answerMetrics?: TurnMetrics;
  /** The chat's own empty folder the model ran in, once known. */
  cwd?: string;
  /** Accumulated model thinking/reasoning text (hidden by default, shown via Chat AI View slider). */
  thinking: string;
  /** Tool names/titles invoked during this turn. */
  toolsUsed: string[];
  /** Captured outbound privacy & prompt preview for the Chat AI View inspector. */
  aiTrace?: ChatAiTrace;
  /** Structured visual cards (charts, local weather, news) captured during this turn. */
  visualCards?: ChatVisualPayload;
}

export const newReplyTurn = (): ReplyTurn => ({
  streamed: "",
  parts: [],
  webRead: newTally(),
  thinking: "",
  toolsUsed: [],
});

/**
 * The files from the +: text read once and kept with the message, so later
 * turns see it too; images go with this turn only (`chatFiles.ts`). Documents,
 * images, video and audio are read on this computer first (most already were,
 * in the input box), so the model gets their text.
 */
export async function readTurnFiles(attached: readonly Attachment[], harness: ChatHarness): Promise<ReadChatFiles> {
  if (!attached.length) return { files: [], images: [], refused: [] };
  return readChatFiles(await readUnreadAttachments(attached), harness, HARNESS_TITLE[harness], readTextFile);
}

/**
 * What past chats remember about `query`, by topic, if the engine answers
 * within [`ENGINE_TIMEOUT_MS`]; null when it did not. Incord Mini gets the
 * plain notes: the topic headings made it answer an older question.
 */
export async function recallForTurn(query: string, scope: ChatScope, chatId: string, local: boolean): Promise<string[] | null> {
  const recallTimer = new AbortController();
  const timer = window.setTimeout(() => recallTimer.abort(), ENGINE_TIMEOUT_MS);
  try {
    const hits =
      scope.recall.length === 1
        ? await recallChatMemory(query, recallTimer.signal, scope.recall[0], true)
        : await recallAcross(query, scope.recall, recallTimer.signal, 6, true);
    const recalled = await chatTopicMemory(hits, chatId);
    return local ? recalled.notes : recalled.lines;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

const plainText = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Too short to say a turn of the chat from a memory line that merely contains it. */
const OWN_TURN_MIN_CHARS = 20;

/**
 * The recalled memory lines without any that only repeat this chat's own
 * turns. Recall leaves out the chat's own conversation by its id
 * (`chatTopics.ts` chatTopicMemory), but a turn saved under another id (a chat
 * saved twice, as `wsession-…` and a second id, the memory-quality plan's A3)
 * comes back as "memory", and a model shown its own last reply as an earlier
 * chat's note copies it into the new answer. A line is dropped when, as plain
 * text, it holds or is held by one of this chat's turns or the message just
 * asked; topic headings are kept.
 */
export function withoutOwnTurns(memory: readonly string[], history: readonly ChatMessage[], asked: string): string[] {
  const own = [...history.map((m) => m.text), asked].map(plainText).filter((t) => t.length >= OWN_TURN_MIN_CHARS);
  return memory.filter((line) => {
    if (/^\s*-\s*(Topic |From an earlier chat)/.test(line)) return true;
    const note = plainText(line.replace(/^\s*-\s*(\([^)]*\)\s*)?/, ""));
    if (note.length < OWN_TURN_MIN_CHARS) return true;
    return !own.some((turn) => turn.includes(note) || note.includes(turn));
  });
}

/** One reply's question and settings. */
export interface ReplyRequest {
  harness: ChatHarness;
  model: string;
  modelSettings: Record<string, string>;
  scope: ChatScope;
  chatId: string;
  /** The words typed; `asked` is what the model reads (words and files). */
  text: string;
  asked: string;
  history: ChatMessage[];
  images: Attachment[];
  memory: string[];
  /** This chat's memory topic (`memory/model/topicMemory.ts` sessionTopicId). */
  topic: Awaited<ReturnType<typeof sessionTopicId>>;
  withResearch: boolean;
  /** The chat is in Whiteboard mode (whiteboard/model/whiteboardMode.ts): the reply is drawn on the board. */
  whiteboard?: boolean;
  /** Optional live system context (weather, date/day) so weather questions render visual boxes. */
  liveContext?: LiveSystemContext | null;
  signal: AbortSignal;
}

function newsUsageTag(news: Awaited<ReturnType<typeof lookupChatNews>>, local: boolean): string {
  if (!news) return "none";
  if (local) return news.articles.length ? "headlines-by-code" : "reason-by-code";
  return news.articles.length ? "prompt" : "reason-in-prompt";
}

async function resolveNewsAndLocalEarlyExit(req: ReplyRequest, hooks: ReplyHooks, local: boolean) {
  const sources = loadMcpSources();
  const news = await lookupChatNews({ text: req.text, sources });
  const noNews = news ? newsFailureNotice(news) : null;
  if (noNews) hooks.notice("news-source", noNews.title, noNews.detail);
  const asking = sources.filter((source) => source.enabled && source.url.trim()).map((source) => source.label);
  appLog(
    "news.chat",
    `asked=${news ? "yes" : "no"} sources=${asking.join(", ") || "none"} found=${news?.articles.length ?? 0} used=${newsUsageTag(news, local)}`,
  );
  if (local && news) {
    return { earlyReply: news.articles.length ? newsHeadlinesReply(news, newsTopic(req.text)) : newsFailureReply(news), sources, news };
  }
  const cannot = local ? localCannot(req.text) : null;
  if (cannot) return { earlyReply: cannot, sources, news };
  if (local && (await localModelLoaded()) === false) {
    hooks.notice("model-start", "Starting Incord Mini on this PC", "This first reply takes about 20 seconds longer.");
  }
  return { earlyReply: null as string | null, sources, news };
}

function createModelCaller(
  req: ReplyRequest,
  cwd: string,
  agentTools: boolean,
  local: boolean,
  answerer: string,
  defaultMessages: ReturnType<typeof plainChatTurns> | undefined,
  hooks: ReplyHooks,
  turn: ReplyTurn,
) {
  const { harness, model, scope, signal } = req;
  return async (prompt: string, holdSearch: boolean, messages = defaultMessages): Promise<string> => {
    const meter = new MetricsMeter();
    turn.streamed = "";
    const startedAt = Date.now();
    const runWithAccount = (providerAccountId: string | undefined) => {
      appLog(
        `chat.${harness}`,
        `start model=${nativeModelId(model) || "default"}${providerAccountId ? ` account=${providerAccountId}` : ""}`,
      );
      return runHarnessTextPrompt({
        harness,
        cwd,
        providerAccountId,
        model: nativeModelId(model) || undefined,
        modelSettings: req.modelSettings,
        intent: "plan",
        research: agentTools,
        assistantTools: !local && harness === "api" && loadChatAgentTools(),
        explain: true,
        studio: scope.errorKey === "design",
        prompt,
        messages,
        attachments: req.images.length ? req.images : undefined,
        timeoutMs: REPLY_TIMEOUT_MS,
        signal,
        onEvent: (event: HarnessEvent) => handleReplyHarnessEvent(event, meter, local, holdSearch, hooks, turn),
      });
    };
    const triedAccounts = new Set<string>();
    let accountId = resolveChatProviderAccountId(harness, model);
    try {
      let answer = "";
      for (;;) {
        if (accountId) triedAccounts.add(accountId);
        try {
          answer = await runWithAccount(accountId);
          break;
        } catch (err) {
          if (signal.aborted || !shouldRetryChatOnSiblingAccount(harness, err)) throw err;
          const fallbackAccountId = nextChatFallbackAccountId(harness, triedAccounts, model);
          if (!fallbackAccountId) throw err;
          turn.streamed = "";
          appLog(`chat.${harness}`, `retry account=${fallbackAccountId} after=${oneLine(reasonText(err), 160)}`);
          accountId = fallbackAccountId;
        }
      }
      const finalText = answer.trim() ? answer : turn.streamed;
      appLog(`chat.${harness}`, `done ms=${Date.now() - startedAt} chars=${finalText.length}`);
      return finalText;
    } finally {
      turn.answerMetrics = meter.total;
      turn.parts.push(modelPart(`Answer · ${answerer}`, turn.answerMetrics));
    }
  };
}

function handleReplyHarnessEvent(
  event: HarnessEvent,
  meter: MetricsMeter,
  local: boolean,
  holdSearch: boolean,
  hooks: ReplyHooks,
  turn: ReplyTurn,
) {
  meter.onEvent(event);
  if ((event.type === "tool.started" || event.type === "tool.updated") && event.explain) {
    hooks.onExplain?.(event.callId, event.explain);
  }
  if (event.type === "tool.started" && event.title && !event.explain) {
    if (!turn.toolsUsed.includes(event.title)) turn.toolsUsed.push(event.title);
  }
  if (event.type === "reasoning.delta" && event.text) {
    turn.thinking += event.text;
  }
  if (event.type === "status" && event.key === "mcp-source") {
    hooks.notice("news-source", "A news source did not connect", event.text);
  }
  if (event.type === "message.delta") {
    turn.streamed += event.text;
    const holdTool = !local && ((holdSearch && mayBeSearchRequest(turn.streamed)) || mayBeWatchmanToolCall(turn.streamed));
    if (!local && !holdTool) hooks.onText(turn.streamed);
  }
}

async function cleanOrRetryLocalReply(
  said: string,
  req: ReplyRequest,
  ask: (prompt: string, holdSearch: boolean, messages?: ReturnType<typeof plainChatTurns>) => Promise<string>,
  plainFor: (history: ChatMessage[]) => ReturnType<typeof plainChatTurns>,
): Promise<string> {
  const earlier = req.history.filter((m) => m.role === "assistant").map((m) => m.text.replace(STOPPED_MARK, ""));
  const first = cleanLocalReply(said, earlier);
  const again = first.text ? null : cleanLocalReply(await ask(req.asked, false, plainFor([])), []);
  const final = (again ?? first).text;
  appLog(
    "chat.local",
    `copied=${first.copied} claims=${first.claims} retried=${again ? "yes" : "no"} left=${final ? "some" : "none"}`,
  );
  return final || NO_NEW_ANSWER;
}

async function buildReplyPromptInput(params: {
  req: ReplyRequest;
  agentTools: boolean;
  local: boolean;
  sources: Awaited<ReturnType<typeof resolveNewsAndLocalEarlyExit>>["sources"];
  news: Awaited<ReturnType<typeof resolveNewsAndLocalEarlyExit>>["news"];
}) {
  const { req, agentTools, local, sources, news } = params;
  const profile = await loadProfile().catch(() => profileSnapshot());
  const owner =
    profile.status === "saved" ? { name: profile.profile.name, about: profile.line, dob: profile.profile.dob } : undefined;
  const memory = withoutOwnTurns(req.memory, req.history, req.asked);
  const maxPromptTokens = local ? await localMaxPromptTokens() : undefined;
  const plainFor = (history: ChatMessage[]) =>
    plainChatTurns(history, req.asked, { memory, owner, news: interestHeadlines(), maxPromptTokens });
  const hasAssistantReply = req.history.some((m) => m.role === "assistant" && m.text.trim() !== "");
  const hasEnabledNewsSource = sources.some((source) => source.enabled && source.url.trim());
  const lastTurnText = req.history.slice(-2).map((m) => m.text.slice(0, 140)).join(" ");
  const dnaLookupQuery = [typeof req.topic === "string" ? req.topic : "", lastTurnText, req.text || req.asked]
    .filter((s) => s.trim().length > 0)
    .join(" ")
    .slice(0, 360);
  const isPersonalChat = Boolean(req.scope.chatWindow || (req.scope.save && "userChat" in req.scope.save));
  const [requestBlock, indexedDnaRes, coreDnaRes, personalContextData, proactiveUmaTopicBlock] = await Promise.all([
    chatRequestBlock(req.text || req.asked, req.scope.save),
    isPersonalChat && dnaLookupQuery.trim()
      ? queryScopedDna({
          grantee: "personal_assistant.assistant",
          session_id: req.chatId || "watchman-chat",
          query: dnaLookupQuery,
          limit: 6,
        }).catch(() => null)
      : Promise.resolve(null),
    isPersonalChat
      ? queryScopedDna({
          grantee: "personal_assistant.assistant",
          session_id: req.chatId || "watchman-chat",
          query: "name profile interests holdings projects work location",
          limit: 6,
        }).catch(() => null)
      : Promise.resolve(null),
    !local
      ? fetchPersonalContextWithData(req.text || req.asked, req.signal, {}, req.liveContext).catch(() => ({
          block: "",
          researchRows: [],
          liveWeather: null,
        }))
      : Promise.resolve({ block: "", researchRows: [], liveWeather: null }),
    isPersonalChat && dnaLookupQuery.trim()
      ? (consumePrewarmedUmaTopic(req.text || req.asked) ??
          buildProactiveUmaTopicContext(dnaLookupQuery, req.signal)).catch(() => "")
      : Promise.resolve(""),
    req.scope.chatWindow
      ? syncChatDetectedRelationshipAndMedia(req.text || req.asked, req.images.length > 0, req.signal).catch(() => false)
      : Promise.resolve(false),
  ]);
  const personalContext = personalContextData.block;
  const researchRows = personalContextData.researchRows;
  const liveWeather = personalContextData.liveWeather;
  const indexedDnaLines: string[] = [];
  const seenDnaKeys = new Set<string>();
  const combinedDnaItems = [
    ...(coreDnaRes?.ok && Array.isArray((coreDnaRes.data as { results?: unknown }).results)
      ? ((coreDnaRes.data as { results: unknown[] }).results)
      : []),
    ...(indexedDnaRes?.ok && Array.isArray((indexedDnaRes.data as { results?: unknown }).results)
      ? ((indexedDnaRes.data as { results: unknown[] }).results)
      : []),
  ];
  for (const item of combinedDnaItems) {
    if (indexedDnaLines.length >= 10) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as { table?: string; id?: string; data?: Record<string, unknown> };
    const key = `${rec.table ?? "dna"}:${rec.id ?? ""}`;
    if (rec.id && seenDnaKeys.has(key)) continue;
    if (rec.id) seenDnaKeys.add(key);
    const d = rec.data ?? {};
    const signal =
      (typeof d.distilled_signal === "string" && d.distilled_signal) ||
      (typeof d.value === "string" && `${rec.id ?? ""}: ${d.value}`) ||
      (typeof d.display_name === "string" && `${d.display_name} (${String(d.relation ?? "contact")})`) ||
      (typeof d.name === "string" && `${d.name} (${String(d.status ?? "")})`) ||
      "";
    if (!signal) continue;
    const rx = typeof d.user_reaction === "string" && d.user_reaction ? ` [past user reaction: ${d.user_reaction}]` : "";
    const note = typeof d.reaction_note === "string" && d.reaction_note ? ` — ${d.reaction_note}` : "";
    indexedDnaLines.push(`- [${rec.table ?? "dna"}] ${signal.slice(0, 220)}${rx}${note}`);
  }
  const userRawText = req.text || req.asked;
  const computerUseQuiet = isComputerUseRequest(userRawText) || isIncuSessionActive();
  const baseInstructions = computerUseQuiet
    ? stripDnaCuriosityForComputerUse(req.scope.instructions)
    : req.scope.instructions?.trim();
  const incuSessionLine = computerUseQuiet ? formatIncuSessionBlock() : "";
  const appScopedNotesBlock = computerUseQuiet
    ? buildScopedAppNotesPrompt(getIncuSession().activeApp)
    : "";
  let spatialGroundingBlock = "";
  if (computerUseQuiet) {
    computerUseVision.markActiveControl();
    spatialGroundingBlock = await getComputerUseSpatialGroundingBlock().catch(() => "");
  }
  const instructionParts = [
    baseInstructions,
    OPTION_DISAMBIGUATION_PROMPT_RULE,
    computerUseQuiet ? COMPUTER_USE_QUIET_MODE_RULE : "",
    incuSessionLine,
    appScopedNotesBlock,
    spatialGroundingBlock,
    proactiveUmaTopicBlock.trim(),
    indexedDnaLines.length
      ? `Indexed DNA & past user reactions matching this topic/question:\n${indexedDnaLines.join("\n")}`
      : "",
  ].filter(Boolean);
  const instructionsWithIndexedDna = instructionParts.length ? instructionParts.join("\n\n") : req.scope.instructions;
  const prompt = {
    history: req.history,
    message: req.asked,
    memory,
    topic: req.topic,
    who: profileBlock(profile, hasAssistantReply),
    instructions: instructionsWithIndexedDna,
    agentTools,
    newsSource: chatNewsTools({ harness: req.harness, agentTools, sources }).length > 0,
    newsBlock: newsPromptBlock(news) || (hasEnabledNewsSource ? NEWS_HINT : ""),
    requestBlock,
    whiteboard: req.whiteboard === true,
    autoWhiteboard: req.whiteboard !== true && shouldAutoWhiteboard(req.text || req.asked),
    watchmanTools: !local,
    personalContext,
  };
  return {
    plainFor,
    prompt,
    researchRows,
    liveWeather,
    profile: profile.status === "saved" ? profile.profile : undefined,
    privacyProtected: profile.status === "saved" ? profile.privacyProtected !== false : true,
  };
}

const REPEAT_LAST_REPLY_RE =
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:rep(?:eat|ert|at|lay)(?:\s+(?:that|it|this|again|last|the\s+last(?:\s+(?:reply|message|chat|answer))?))*|pard[eo]n(?:\s+me)?|come\s+again|say\s+(?:that\s+|it\s+)?again|tell\s+(?:me\s+)?(?:that\s+|it\s+)?agai?n|re-?r(?:ead|ede)(?:\s+(?:that|it|again|last))?|read\s+(?:that\s+|it\s+|the\s+last\s+(?:reply|message|chat)\s+)?again|what\s+did\s+you\s+(?:just\s+)?say|one\s+more\s+time|again)(?:\s+please)?[?!.\s]*$/i;

const lastAssistantReplyByChat = new Map<string, string>();

/** True when the user asks to replay/re-read the last assistant reply (0 tokens, zero LLM calls, accent-tolerant). */
export function isRepeatLastReplyRequest(raw: string): boolean {
  const clean = normalizeAccentText(raw).replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 56) return false;
  return REPEAT_LAST_REPLY_RE.test(clean);
}

/** Find the most recent non-empty assistant reply from chat history or in-memory cache. */
export function findLastAssistantReply(history: readonly ChatMessage[], chatId?: string): string | null {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const m = history[i]!;
    if (m.role !== "assistant") continue;
    const text = m.text.replace(STOPPED_MARK, "").trim();
    if (text) return text;
  }
  if (chatId) {
    const cached = lastAssistantReplyByChat.get(chatId)?.trim();
    if (cached) return cached;
  }
  return null;
}

/** Remember the latest assistant reply for instant zero-token replay on repeat/pardon commands. */
function rememberAssistantReply(chatId: string | undefined, text: string): string {
  const clean = text.trim();
  if (chatId && clean) {
    lastAssistantReplyByChat.set(chatId, clean);
    if (lastAssistantReplyByChat.size > 40) {
      const oldest = lastAssistantReplyByChat.keys().next().value;
      if (oldest !== undefined) lastAssistantReplyByChat.delete(oldest);
    }
  }
  return text;
}

/**
 * The reply to `req`: Research first when asked for, then one call of the
 * picked model, and when that call asks to search the web (`webTool.ts`), the
 * searches on this machine and a second call with what they found. Usage goes
 * into `turn` as it happens. Throws on a failure or a stop; `turn.streamed`
 * then holds what had arrived.
 */
export async function produceReply(req: ReplyRequest, hooks: ReplyHooks, turn: ReplyTurn): Promise<string> {
  const { harness, model } = req;
  const local = harness === "local";
  if (!req.asked.trim()) throw new Error("None of the files could be read, and the message had no words.");

  // Zero-token instant replay when the user says "repeat", "pardon", "say again", "tell again", "read again".
  if (isRepeatLastReplyRequest(req.text || req.asked)) {
    const lastReply = findLastAssistantReply(req.history, req.chatId);
    if (lastReply) {
      turn.streamed = lastReply;
      turn.parts.push({
        label: "Replayed last reply · Instant (0 tokens)",
        note: "From conversation memory",
      });
      hooks.onText(lastReply);
      return lastReply;
    }
  }

  // Zero-token instant playback when the user asks to play/read a card's pre-recorded voice summary.
  if (isPlayCardSummaryRequest(req.text || req.asked)) {
    const match = findMatchingCardAudio(req.text || req.asked);
    if (match) {
      turn.streamed = match.spokenText;
      turn.parts.push({
        label: "Played pre-recorded card summary · Instant (0 tokens)",
        note: match.title,
      });
      hooks.onText(match.spokenText);
      void toggleCardAudioPlayback(match.cardId, match.spokenText);
      return match.spokenText;
    }
  }

  // Zero-LLM instant FIFO Computer-Use fast path (~50ms, 0 cloud tokens, 0 DNA questions):
  // executes chained browser/site/search/app/undo/organize commands sequentially and keeps
  // active browser + site context connected across turns.
  // Voice/Chat Option A / Option B / Option C Disambiguation + Jarhead-Style Multi-Task Incu Queue:
  // 0) 0-token queue controls ("what is in the queue?", "cancel task 2", "clear queue")
  // 1) Resolve pending Option A/B/C reply (including spontaneous LLM-generated Option A/B/C choices)
  // 2) Split & execute compound multi-task requests across screen + background lanes
  // 3) Detect single-task multi-asset ambiguity (e.g. Chrome open + Watchman available for a Twitter/X post or URL)
  if (req.scope.chatWindow) {
    const rawUserMsg = req.text || req.asked;
    const chatKey = req.chatId || "default";

    const queueCmd = await tryHandleIncuQueueCommand(rawUserMsg);
    if (queueCmd.matched) {
      turn.streamed = queueCmd.reply;
      for (const t of queueCmd.toolsUsed) {
        if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
      }
      turn.parts.push({ label: "Incu Multi-Task Queue · Instant (0 tokens)", note: queueCmd.toolsUsed.join(", ") });
      hooks.onText(queueCmd.reply);
      return rememberAssistantReply(req.chatId, queueCmd.reply);
    }

    const resolvedChoice = await resolveOptionDisambiguationReply({
      chatId: chatKey,
      userText: rawUserMsg,
      lastAssistantText: findLastAssistantReply(req.history, req.chatId) ?? undefined,
    });
    if (resolvedChoice.kind === "cancelled") {
      turn.streamed = resolvedChoice.reply;
      turn.parts.push({ label: "Option disambiguation · Cancelled (0 tokens)", note: "User cancelled" });
      hooks.onText(resolvedChoice.reply);
      return rememberAssistantReply(req.chatId, resolvedChoice.reply);
    }
    if (resolvedChoice.kind === "executed") {
      turn.streamed = resolvedChoice.reply;
      for (const t of resolvedChoice.toolsUsed) {
        if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
      }
      turn.parts.push({
        label: `Selected Option ${resolvedChoice.chosenLetter} · Instant (0 tokens)`,
        note: resolvedChoice.toolsUsed.join(", "),
      });
      hooks.onText(resolvedChoice.reply);
      return rememberAssistantReply(req.chatId, resolvedChoice.reply);
    }
    if (resolvedChoice.kind === "clarified") {
      turn.parts.push({
        label: `Resolved Option ${resolvedChoice.chosenLetter}`,
        note: resolvedChoice.chosenLabel,
      });
      req = {
        ...req,
        text: resolvedChoice.clarifiedPrompt,
        asked: resolvedChoice.clarifiedPrompt,
      };
    } else {
      // 1b. Watchman Operator direct project/history session opener (with closed-loop UI verification & Option A/B/C)
      const sessionOpen = await tryOpenWatchmanSessionByVoice({
        chatId: chatKey,
        userText: rawUserMsg,
      });
      if (sessionOpen.matched) {
        turn.streamed = sessionOpen.reply;
        for (const t of sessionOpen.toolsUsed) {
          if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
        }
        turn.parts.push({
          label: sessionOpen.ok
            ? "Watchman Operator · Verified (0 tokens)"
            : "Watchman Operator · Verification failed",
          note: sessionOpen.toolsUsed.join(", "),
        });
        hooks.onText(sessionOpen.reply);
        return rememberAssistantReply(req.chatId, sessionOpen.reply);
      }

      // 1c. Visual-First App Discovery -> live screen OCR -> clickable Option A / Option B / Option C (0 tokens)
      const visualBrowse = parseVisualAppBrowseIntent(rawUserMsg);
      if (visualBrowse) {
        const visualRes = await runVisualAppBrowseAndOfferOptions({
          chatId: chatKey,
          userText: rawUserMsg,
          intent: visualBrowse,
        });
        turn.streamed = visualRes.reply;
        for (const t of visualRes.toolsUsed) {
          if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
        }
        turn.parts.push({
          label:
            visualRes.optionsCount >= 2
              ? `Visual Screen Options · ${visualRes.optionsCount} items (0 tokens)`
              : "Visual Computer Use · Instant (0 tokens)",
          note: visualRes.toolsUsed.join(", "),
        });
        hooks.onText(visualRes.reply);
        return rememberAssistantReply(req.chatId, visualRes.reply);
      }

      const clauses = splitCompoundIncuTasks(rawUserMsg);
      if (clauses.length >= 2) {
        const queued = incuTaskQueue.enqueueClauses(clauses);
        const batch = await incuTaskQueue.runBatch({ chatId: chatKey, tasks: queued });
        for (const t of batch.toolsUsed) {
          if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
        }
        if (batch.waitingChoice || batch.remainingForLlm.length === 0) {
          const replyText = batch.summaryReply || "Completed queued tasks.";
          turn.streamed = replyText;
          turn.parts.push({
            label: `Incu Multi-Task Queue · ${batch.completed.length}/${queued.length} done (0 tokens)`,
            note: batch.toolsUsed.join(", ") || "Multi-task queue",
          });
          hooks.onText(replyText);
          return rememberAssistantReply(req.chatId, replyText);
        }
        // Fast steps already ran; hand ONLY the remaining complex queued step(s) to the LLM with carried context!
        const doneContext = batch.completed.length
          ? `Already completed earlier queued steps (do NOT repeat them):\n${batch.completed.map((t) => `- #${t.index}: ${t.name} (${t.reply ?? "done"})`).join("\n")}\n\n`
          : "";
        const pendingContext = batch.remainingForLlm
          .map(
            (t) =>
              `- #${t.index}: ${t.rawText}${t.inheritedBrowser ? ` [use browser="${t.inheritedBrowser}"]` : ""}`,
          )
          .join("\n");
        const handoff = `${doneContext}Execute the remaining queued task(s) in order:\n${pendingContext}`;
        turn.parts.push({
          label: `Incu Multi-Task Queue · ${batch.completed.length} instant, ${batch.remainingForLlm.length} handed to AI`,
          note: batch.toolsUsed.join(", ") || "Multi-task queue",
        });
        req = { ...req, text: handoff, asked: handoff };
      } else {
        const ambiguous = detectAndStoreAmbiguousRequest({
          chatId: chatKey,
          userText: rawUserMsg,
        });
        if (ambiguous) {
          turn.streamed = ambiguous.reply;
          turn.parts.push({
            label: "Clarifying options (Option A / B / C · 0 tokens)",
            note: `${ambiguous.pending.options.length} choices`,
          });
          hooks.onText(ambiguous.reply);
          return rememberAssistantReply(req.chatId, ambiguous.reply);
        }
      }
    }

    const fastIncu = await tryFastIncuPlan(req.text || req.asked);
    if (fastIncu.matched) {
      turn.streamed = fastIncu.reply;
      for (const t of fastIncu.toolsUsed) {
        if (!turn.toolsUsed.includes(t)) turn.toolsUsed.push(t);
      }
      turn.parts.push({
        label: "Incu Computer Use · Instant FIFO (0 tokens)",
        note: fastIncu.toolsUsed.join(", "),
      });
      hooks.onText(fastIncu.reply);
      return rememberAssistantReply(req.chatId, fastIncu.reply);
    }
  }

  const { earlyReply, sources, news } = await resolveNewsAndLocalEarlyExit(req, hooks, local);
  if (earlyReply !== null) {
    turn.visualCards = buildChatVisualsFromTurn({
      userPrompt: req.text || req.asked,
      news,
      liveContext: req.liveContext,
    });
    return rememberAssistantReply(req.chatId, earlyReply);
  }

  const answerer = findModel(model)?.name ?? model;
  const cwd = await chatWorkspaceDir();
  turn.cwd = cwd;
  const readerInstalled = harness !== "api" && loadChatAgentTools() ? false : !local && (await webReaderAvailable());
  const tools = chatToolPlan({
    agentTools: loadChatAgentTools() && harness !== "api",
    research: req.withResearch,
    readerInstalled,
    toolless: local,
  });
  const reader = tools.localReader ? localWebReader : undefined;
  const findings = req.withResearch ? await researchFindings(req, hooks, turn, cwd, reader) : undefined;
  const { plainFor, prompt, researchRows, liveWeather, profile, privacyProtected } = await buildReplyPromptInput({
    req,
    agentTools: tools.agentTools,
    local,
    sources,
    news,
  });
  turn.visualCards = buildChatVisualsFromTurn({
    userPrompt: req.text || req.asked,
    news,
    liveContext: req.liveContext,
    liveWeather,
    researchRows: researchRows as Array<Record<string, unknown>>,
  });

  const webTool = tools.webTool;
  let outboundPrompt = buildChatPrompt({ ...prompt, findings, tools: webTool ? WEB_TOOL_RULES : undefined });
  let tokensProtected: string[] = [];
  let localTokenMap: Record<string, string> = buildProfileTokenMap(profile);
  if (!local && privacyProtected) {
    const masked = await tokenizeForCloud(outboundPrompt);
    outboundPrompt = masked.text;
    tokensProtected = masked.tokens_used ?? [];
    localTokenMap = buildProfileTokenMap(profile, masked.token_map);
  }
  const streamHooks: ReplyHooks =
    !local && privacyProtected
      ? {
          ...hooks,
          onText: (rawStreamed) => hooks.onText(detokenizeStreamingText(rawStreamed, localTokenMap, false)),
        }
      : hooks;
  const ask = createModelCaller(
    req,
    cwd,
    tools.agentTools,
    local,
    answerer,
    local ? plainFor(req.history) : undefined,
    streamHooks,
    turn,
  );
  const promptPreviewSource = !local && privacyProtected ? (await tokenizeForCloud(req.asked)).text : req.asked;
  turn.aiTrace = {
    privacyProtected: !local && privacyProtected,
    tokensProtected,
    sentProfile: prompt.who || undefined,
    sentPromptPreview: promptPreviewSource.slice(0, 600),
  };

  const finalizeReply = async (rawReply: string, allowSelfCorrect = true): Promise<string> => {
    const syncRestored = privacyProtected ? detokenizeStreamingText(rawReply, localTokenMap, true) : rawReply;
    const detokenized = privacyProtected ? await detokenizeLocal(syncRestored) : syncRestored;
    const wb = extractWhiteboardCalls(detokenized);
    const wm = extractWatchmanActionCalls(wb.cleanText);

    let out = wm.cleanText;
    const notes: string[] = [];
    let wbExecutedCount = 0;
    let wbFailed = false;

    if (wb.calls.length) {
      const res = await runWhiteboardCalls(wb.calls, {
        signal: req.signal,
        onTool: (toolName) => {
          if (!turn.toolsUsed.includes(toolName)) turn.toolsUsed.push(toolName);
        },
      });
      wbExecutedCount = res.executed.length;
      wbFailed = res.failed.length > 0;
      if (res.executed.length) {
        turn.parts.push({
          label: "Watchman Whiteboard · HTTP API",
          note: `${res.executed.length} tool call${res.executed.length === 1 ? "" : "s"}`,
        });
      }
      if (res.failed.length) {
        const first = res.failed[0]!;
        notes.push(`Whiteboard tool ${first.tool} failed: ${first.error}.`);
      } else if (!out) {
        out = "Drawn on Watchman Whiteboard.";
      }
    }

    if (wm.calls.length) {
      const res = await runWatchmanActionCalls(wm.calls, {
        signal: req.signal,
        onTool: (toolName) => {
          if (!turn.toolsUsed.includes(toolName)) turn.toolsUsed.push(toolName);
        },
      });
      if (res.executed.length) {
        turn.parts.push({
          label: "Watchman Personal Tools · HTTP API",
          note: `${res.executed.length} action${res.executed.length === 1 ? "" : "s"}`,
        });
      }
      if (res.failed.length) {
        const first = res.failed[0]!;
        notes.push(`Watchman action ${first.tool} failed: ${first.error}.`);
      } else if (res.details?.length) {
        for (const d of res.details) {
          if (!out.toLowerCase().includes(d.toLowerCase().slice(0, 32))) {
            notes.push(d);
          }
        }
      } else if (!out) {
        out = "Done via Watchman personal tools.";
      }
    }

    // Deterministic Document/Page safety net: if the user asked to draft/create a document/page
    // and the model returned a full drafted body in chat WITHOUT invoking any document/notes tool,
    // automatically save & open it as a real Watchman Explainer Page so the user gets a real editable doc!
    const usedDocTool = wm.calls.some(
      (c) =>
        c.tool === "notes_write" ||
        c.tool === "computer_file_write" ||
        (c.tool === "watchman_operator" &&
          /^notes\.(?:create_explainer|surgical_edit|write|open)$/i.test(String(c.args.action ?? ""))),
    );
    if (
      !usedDocTool &&
      req.scope.chatWindow &&
      isDocumentDraftRequest(req.text || req.asked) &&
      out.trim().length >= 180
    ) {
      try {
        const docTitle = extractDocumentTitleFromPromptOrBody(req.text || req.asked, out);
        const created = await createExplainerPageViaOperator({
          title: docTitle,
          body: out.trim(),
        });
        if (created.ok) {
          if (!turn.toolsUsed.includes("watchman.operator.notes_create_explainer")) {
            turn.toolsUsed.push("watchman.operator.notes_create_explainer");
          }
          turn.parts.push({
            label: "Watchman Pages · Created & Opened",
            note: created.note.title,
          });
          notes.push(`Saved & opened in Watchman Pages: **${created.note.title}**.`);
        }
      } catch {
        // Non-fatal: keep drafted text in chat if note storage is unavailable.
      }
    }

    if (notes.length) {
      out = out ? `${out}\n\n${notes.join(" ")}` : notes.join(" ");
    }

    const whiteboardRequested = Boolean(prompt.whiteboard || prompt.autoWhiteboard);
    const hasLiveData = Boolean(prompt.personalContext?.trim() || findings?.trim());
    const hasMissingDnaTask = Boolean(prompt.instructions && prompt.instructions.includes("MANDATORY DNA FILLING TASK"));
    const verdict = judgeChatReply({
      question: req.text || req.asked,
      reply: out,
      chatWindow: Boolean(req.scope.chatWindow),
      whiteboardRequested,
      whiteboardCallsExecuted: wbExecutedCount,
      whiteboardFailed: wbFailed,
      hasLiveData,
      hasMissingDnaTask,
    });

    // Live self-correction: if the first reply clearly missed requirements, tell the user
    // "I think I can do better — just a moment…" and retry ONCE with exact judge guidance.
    if (allowSelfCorrect && !local && verdict.needsRetry && !req.signal.aborted) {
      appLog("chat.reply_judge", `retry issues=${verdict.issues.map((i) => i.code).join(",")}`);
      hooks.onText(SELF_CORRECT_MESSAGE);
      let retryPrompt = `${outboundPrompt}\n\n${verdict.retryInstructions}`;
      if (privacyProtected) {
        const maskedRetry = await tokenizeForCloud(retryPrompt);
        retryPrompt = maskedRetry.text;
        if (maskedRetry.token_map) {
          Object.assign(localTokenMap, buildProfileTokenMap(undefined, maskedRetry.token_map));
        }
      }
      try {
        const improvedRaw = await ask(retryPrompt, false);
        const improvedOut = await finalizeReply(improvedRaw, false);
        recordReplyJudgeTurn({
          question: req.text || req.asked,
          reply: improvedOut,
          mode: req.scope.chatWindow ? "assistant" : "plain",
          issues: verdict.issues,
          retried: true,
          hadLiveData: hasLiveData,
          hadWhiteboard: whiteboardRequested,
        });
        return improvedOut;
      } catch {
        // If retry fails, fall back cleanly to the original reply below.
      }
    }

    if (req.scope.chatWindow) {
      recordReplyJudgeTurn({
        question: req.text || req.asked,
        reply: out,
        mode: "assistant",
        issues: verdict.issues,
        retried: !allowSelfCorrect,
        hadLiveData: hasLiveData,
        hadWhiteboard: whiteboardRequested,
      });
    }

    // Passively capture real Chat / Research turn performance into the background Model Benchmark.
    const wasSelfCorrected = !allowSelfCorrect;
    const am = turn.answerMetrics;
    recordAutoTaskBenchmark({
      source: req.withResearch ? "research" : "chat",
      agent: req.harness,
      model: req.model,
      taskLabel: req.text || req.asked,
      outcome: verdict.pass ? (wasSelfCorrected ? "corrected" : "pass") : "fail",
      remediations: wasSelfCorrected ? 1 : 0,
      inputTokens: am?.inputTokens ?? 0,
      cachedInputTokens: am?.cacheReadTokens ?? 0,
      outputTokens: (am?.outputTokens ?? 0) + (am?.thinkingTokens ?? 0),
      costUsd: am?.costUsd ?? 0,
      evidence: wasSelfCorrected
        ? "reply_judge: self-corrected"
        : verdict.pass
          ? req.withResearch
            ? "inveda+research pass"
            : "reply_judge: pass"
          : verdict.issues.map((i) => i.code).join(", "),
    });

    if (wb.calls.length || wm.calls.length || !allowSelfCorrect) {
      hooks.onText(out);
    }
    return rememberAssistantReply(req.chatId, out);
  };

  const said = await ask(outboundPrompt, webTool);
  if (local) return rememberAssistantReply(req.chatId, await cleanOrRetryLocalReply(said, req, ask, plainFor));

  // 1. Universal pure-HTTP live Chat tool calls (weather, global Yahoo/Inveda markets, news, web, calendar, inbox, coding).
  const liveTools = extractWatchmanLiveToolCalls(said);
  if (liveTools.calls.length > 0) {
    turn.parts[turn.parts.length - 1] = {
      ...turn.parts[turn.parts.length - 1]!,
      label: `Using live tools · ${answerer}`,
    };
    hooks.onText("");
    hooks.onProgress({
      stage: "researching",
      worker: "Watchman Live Tools",
      tasks: liveTools.calls.map((c) => `${c.tool}${typeof c.args.location === "string" ? `: ${c.args.location}` : typeof c.args.query === "string" ? `: ${c.args.query}` : ""}`),
      done: 0,
    });
    const toolRun = await runWatchmanLiveToolCalls(liveTools.calls, {
      signal: req.signal,
      onTool: (toolName) => {
        if (!turn.toolsUsed.includes(toolName)) turn.toolsUsed.push(toolName);
      },
    });
    if (toolRun.executed.length) {
      turn.parts.push({
        label: "Watchman Live Tools · HTTP API",
        note: toolRun.executed.join(", "),
      });
    }
    if (toolRun.liveWeather || toolRun.researchRows.length > 0) {
      turn.visualCards = buildChatVisualsFromTurn({
        userPrompt: req.text || req.asked,
        news,
        liveContext: req.liveContext,
        liveWeather: toolRun.liveWeather ?? liveWeather,
        researchRows: [...researchRows, ...toolRun.researchRows] as Array<Record<string, unknown>>,
      });
    }
    hooks.onProgress({ stage: "answering" });
    const mergedPersonal = [prompt.personalContext?.trim(), toolRun.toolResultsBlock].filter(Boolean).join("\n\n");
    let toolFollowup = buildChatPrompt({ ...prompt, personalContext: mergedPersonal, findings });
    if (privacyProtected) {
      const maskedToolFollowup = await tokenizeForCloud(toolFollowup);
      toolFollowup = maskedToolFollowup.text;
      if (maskedToolFollowup.token_map) {
        Object.assign(localTokenMap, buildProfileTokenMap(undefined, maskedToolFollowup.token_map));
      }
      for (const t of maskedToolFollowup.tokens_used ?? []) {
        if (!turn.aiTrace.tokensProtected.includes(t)) turn.aiTrace.tokensProtected.push(t);
      }
    }
    const toolAnswered = await ask(toolFollowup, false);
    return finalizeReply(toolAnswered);
  }

  const searches = webTool && reader ? searchRequests(said) : null;
  if (!searches || !reader) {
    return finalizeReply(said);
  }
  turn.parts[turn.parts.length - 1] = {
    ...turn.parts[turn.parts.length - 1]!,
    label: `Deciding to search the web · ${answerer}`,
  };
  hooks.onText("");
  const progress = (done: number) =>
    hooks.onProgress({ stage: "researching", worker: LOCAL_READER_NAME, tasks: searches, done });
  progress(0);
  const searched = await runSearches(searches, req.text, reader, progress, turn.webRead);
  turn.parts.push({ label: `Searching and reading the web · ${LOCAL_READER_NAME}`, note: READER_NOTE });
  hooks.onProgress({ stage: "answering" });
  let followupPrompt = buildChatPrompt({ ...prompt, findings: findingsBlock(searched) });
  if (privacyProtected) {
    const maskedFollowup = await tokenizeForCloud(followupPrompt);
    followupPrompt = maskedFollowup.text;
    if (maskedFollowup.token_map) {
      Object.assign(localTokenMap, buildProfileTokenMap(undefined, maskedFollowup.token_map));
    }
    for (const t of maskedFollowup.tokens_used ?? []) {
      if (!turn.aiTrace.tokensProtected.includes(t)) turn.aiTrace.tokensProtected.push(t);
    }
  }
  const finalSaid = await ask(followupPrompt, false);
  return finalizeReply(finalSaid);
}

/**
 * Research's findings for `req`, as the prompt's block. A failed search costs
 * the findings, not the reply: answered without them, as a coding turn does
 * (a session's Research does the same: `proxyResearchForTurn`). A stop is passed on.
 */
async function researchFindings(
  req: ReplyRequest,
  hooks: ReplyHooks,
  turn: ReplyTurn,
  cwd: string,
  reader: typeof localWebReader | undefined,
): Promise<string | undefined> {
  let findings: string | undefined;
  try {
    const found = await research({
      harness: req.harness,
      pickedModel: req.model,
      question: req.text || req.asked,
      context: recentHistory(req.history, RESEARCH_CONTEXT_CHARS)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.trim()}`)
        .join("\n"),
      cwd,
      // This page's memory (the open group's, or the agent's or company's):
      // read before searching, every finding saved there.
      memory: { kind: "chat", scope: req.scope.save },
      sessionId: req.chatId,
      signal: req.signal,
      timeoutMs: REPLY_TIMEOUT_MS,
      onProgress: hooks.onProgress,
      onMemoryError: (message: string) => hooks.fail("research-memory", "Research couldn't use memory", message),
      // Searched and read on this machine when it has a reader: no model tokens.
      reader,
      // The last-30-days sources, as Settings › Research has them (research/stage.ts).
      community: { settings: loadResearchSettings() },
      // A paid web search or a connector refused (bad key, log in again, rate limit): the notice names it.
      onSourceNotice: (message: string) => hooks.fail("research-source", "A research source needs you", message),
    });
    turn.parts.push(...researchParts(found.usage, found.worker.name));
    turn.researchUsage = found.usage;
    if (found.findings.length) findings = findingsBlock(found.findings);
  } catch (reason) {
    if (req.signal.aborted) throw reason;
    hooks.fail("research", "Research failed, answering without it", reasonText(reason));
  }
  hooks.onProgress({ stage: "answering" });
  return findings;
}

/** What `turn` used, for the usage footer of the message that asked (`chatUsage.ts`). */
export function turnUsage(turn: ReplyTurn, startedAt: number, endedAt: number): ChatUsage {
  const saved = turn.researchUsage?.read
    ? readingSavings({
        read: turn.researchUsage.read,
        answer: turn.answerMetrics,
        calls: turn.researchUsage.tasks,
        perCall: turn.researchUsage.planning,
      })
    : readingSavings({ read: turn.webRead, answer: turn.answerMetrics });
  const aiTrace: ChatAiTrace | undefined =
    turn.aiTrace || turn.thinking.trim() || turn.toolsUsed.length
      ? {
          privacyProtected: turn.aiTrace?.privacyProtected ?? false,
          tokensProtected: turn.aiTrace?.tokensProtected ?? [],
          sentProfile: turn.aiTrace?.sentProfile,
          sentPromptPreview: turn.aiTrace?.sentPromptPreview,
          thinking: turn.thinking.trim() || undefined,
          toolsUsed: turn.toolsUsed.length ? [...turn.toolsUsed] : undefined,
        }
      : undefined;
  return {
    startedAt,
    durationMs: endedAt - startedAt,
    parts: turn.parts,
    ...(saved ? { saved } : {}),
    ...(aiTrace ? { aiTrace } : {}),
  };
}

/**
 * `chat` once its reply is over: an empty reply (a failure before any text)
 * is not a turn worth keeping, and the asking message `userId` carries
 * `usage` when the reply used anything.
 */
export function settledChat(chat: ChatThread, userId: string, usage: ChatUsage): ChatThread {
  return {
    ...chat,
    messages: chat.messages
      .filter((m) => m.text.trim() || (m.role === "user" && m.files?.length))
      .map((m) => (m.id === userId && usage.parts.length ? { ...m, usage } : m)),
  };
}
