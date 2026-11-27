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
import { MetricsMeter, READER_NOTE, modelPart, readingSavings, researchParts, type ChatUsage } from "./chatUsage";
import { chatWorkspaceDir } from "./chatWorkspace";
import { findingsBlock, research, type ResearchProgress, type ResearchUsage } from "./research";
import { loadResearchSettings } from "./research/researchSettings";
import { LOCAL_READER_NAME, localWebReader, newTally, webReaderAvailable, type ReadTally } from "./webReader";
import { WEB_TOOL_RULES, mayBeSearchRequest, runSearches, searchRequests } from "./webTool";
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
/** Recall is a nicety: a slow memory engine must not hold up the answer. */
const RECALL_TIMEOUT_MS = 2_500;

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
}

export const newReplyTurn = (): ReplyTurn => ({ streamed: "", parts: [], webRead: newTally() });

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
 * within [`RECALL_TIMEOUT_MS`]; null when it did not. Incord Mini gets the
 * plain notes: the topic headings made it answer an older question.
 */
export async function recallForTurn(query: string, scope: ChatScope, chatId: string, local: boolean): Promise<string[] | null> {
  const recallTimer = new AbortController();
  const timer = window.setTimeout(() => recallTimer.abort(), RECALL_TIMEOUT_MS);
  try {
    const hits =
      scope.recall.length === 1
        ? await recallChatMemory(query, recallTimer.signal, scope.recall[0])
        : await recallAcross(query, scope.recall, recallTimer.signal);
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
  signal: AbortSignal;
}

/**
 * The reply to `req`: Research first when asked for, then one call of the
 * picked model, and when that call asks to search the web (`webTool.ts`), the
 * searches on this machine and a second call with what they found. Usage goes
 * into `turn` as it happens. Throws on a failure or a stop; `turn.streamed`
 * then holds what had arrived.
 */
export async function produceReply(req: ReplyRequest, hooks: ReplyHooks, turn: ReplyTurn): Promise<string> {
  const { harness, model, scope, signal } = req;
  const local = harness === "local";
  if (!req.asked.trim()) throw new Error("None of the files could be read, and the message had no words.");
  // News asked for (chatNews.ts): the owner's news source is asked now, by
  // Watchman, and its articles go to whichever model answers; a source that
  // gave none is told to the owner and to the model, not left as "no access".
  const sources = loadMcpSources();
  const news = await lookupChatNews({ text: req.text, sources });
  const noNews = news ? newsFailureNotice(news) : null;
  if (noNews) hooks.notice("news-source", noNews.title, noNews.detail);
  // One line for every message, no words of it: whether news was asked, of which
  // sources, how many articles came and how they were used (the owner reads it in watchman.log).
  const asking = sources.filter((source) => source.enabled && source.url.trim()).map((source) => source.label);
  const used = !news ? "none" : local ? (news.articles.length ? "headlines-by-code" : "reason-by-code") : news.articles.length ? "prompt" : "reason-in-prompt";
  appLog("news.chat", `asked=${news ? "yes" : "no"} sources=${asking.join(", ") || "none"} found=${news?.articles.length ?? 0} used=${used}`);
  // Incord Mini has no tools and a small model that did not use what it was
  // handed: for news, and for a request to search or save, the answer is written
  // here, never left to the model (the owner, 2026-11-05).
  if (local && news) return news.articles.length ? newsHeadlinesReply(news, newsTopic(req.text)) : newsFailureReply(news);
  const cannot = local ? localCannot(req.text) : null;
  if (cannot) return cannot;
  // The first reply after a start or 10 idle minutes loads the model first.
  if (local && (await localModelLoaded()) === false) {
    hooks.notice("model-start", "Starting Incord Mini on this PC", "This first reply takes about 20 seconds longer.");
  }
  const answerer = findModel(model)?.name ?? model;
  // Its own empty folder: chat never runs an AI in a project or in home.
  const cwd = await chatWorkspaceDir();
  turn.cwd = cwd;
  // Who looks things up (chatTools.ts): the agent with its own tools (Settings ›
  // Chat), or this machine's web reader, Research's searches and a plain reply's own (webTool.ts).
  // An API model has no tools of its own: Watchman's web reader looks things up for it (`providers/api/apiText.ts`).
  const agentTools = loadChatAgentTools() && harness !== "api";
  const tools = chatToolPlan({
    agentTools,
    research: req.withResearch,
    readerInstalled: !agentTools && !local && (await webReaderAvailable()),
    toolless: local,
  });
  const reader = tools.localReader ? localWebReader : undefined;
  const findings = req.withResearch ? await researchFindings(req, hooks, turn, cwd, reader) : undefined;
  // Who is asking (Settings › Profile): the built prompt's block, and Incord Mini's name to use.
  const profile = await loadProfile().catch(() => profileSnapshot());
  const owner =
    profile.status === "saved" ? { name: profile.profile.name, about: profile.line, dob: profile.profile.dob } : undefined;
  // The local model is sent the chat as plain turns instead of a built prompt,
  // cut to the engine's limit of the moment: 1,024 tokens when the model is on
  // the processor, 4,096 on the GPU (localText.ts localMaxPromptTokens).
  const memory = withoutOwnTurns(req.memory, req.history, req.asked);
  const maxPromptTokens = local ? await localMaxPromptTokens() : undefined;
  const plainFor = (history: ChatMessage[]) =>
    plainChatTurns(history, req.asked, { memory, owner, news: interestHeadlines(), maxPromptTokens });
  const plainTurns = local ? plainFor(req.history) : undefined;
  // One call of the picked model, its use recorded as one step. `holdSearch`:
  // the reply may be a search request (webTool.ts), not shown while it may be.
  // `messages`: what Incord Mini is sent, the chat's by default.
  const ask = async (prompt: string, holdSearch: boolean, messages = plainTurns): Promise<string> => {
    const meter = new MetricsMeter();
    turn.streamed = "";
    const startedAt = Date.now();
    // The reply's two ends in the log, so a CLI that starts and never answers shows as a start with no end.
    appLog(`chat.${harness}`, `start model=${nativeModelId(model) || "default"}`);
    try {
      const answer = await runHarnessTextPrompt({
        harness,
        cwd,
        model: nativeModelId(model) || undefined,
        modelSettings: req.modelSettings,
        intent: "plan",
        research: tools.agentTools,
        // A normal question may be answered with a spoken dot-art explanation (`features/explain`).
        explain: true,
        studio: scope.errorKey === "design",
        prompt,
        messages,
        attachments: req.images.length ? req.images : undefined,
        timeoutMs: REPLY_TIMEOUT_MS,
        signal,
        onEvent: (event: HarnessEvent) => {
          meter.onEvent(event);
          if ((event.type === "tool.started" || event.type === "tool.updated") && event.explain) {
            hooks.onExplain?.(event.callId, event.explain);
          }
          // A news source that did not connect to Claude's chat process (claudeText.ts mcpServerProblems).
          if (event.type === "status" && event.key === "mcp-source") {
            hooks.notice("news-source", "A news source did not connect", event.text);
          }
          if (event.type === "message.delta") {
            turn.streamed += event.text;
            // Incord Mini's reply is cleaned in code (localReply.ts) before it is shown, so it is not streamed.
            if (!local && (!holdSearch || !mayBeSearchRequest(turn.streamed))) hooks.onText(turn.streamed);
          }
        },
      });
      appLog(`chat.${harness}`, `done ms=${Date.now() - startedAt} chars=${(answer.trim() ? answer : turn.streamed).length}`);
      return answer.trim() ? answer : turn.streamed;
    } finally {
      turn.answerMetrics = meter.total;
      turn.parts.push(modelPart(`Answer · ${answerer}`, turn.answerMetrics));
    }
  };
  const prompt = {
    history: req.history,
    message: req.asked,
    memory,
    topic: req.topic,
    // As the engine's own hooks put it for its agents.
    who: profileBlock(profile, req.history.some((m) => m.role === "assistant" && m.text.trim() !== "")),
    instructions: scope.instructions,
    agentTools: tools.agentTools,
    // Only when this reply really has the news source's tools (chatTools.ts chatNewsTools).
    newsSource: chatNewsTools({ harness, agentTools: tools.agentTools, sources }).length > 0,
    // Not read as asking for news while a source is on: the model is told how news reaches it, so a wrong guess is answered honestly.
    newsBlock: newsPromptBlock(news) || (sources.some((source) => source.enabled && source.url.trim()) ? NEWS_HINT : ""),
    // The request reader, as an agent's session gets it from the engine's prompt hook (`chatRequestRead.ts`).
    requestBlock: await chatRequestBlock(req.text || req.asked, req.scope.save),
    whiteboard: req.whiteboard === true,
  };
  // A plain reply may search the web itself, on this machine; Research plans its own searches.
  const webTool = tools.webTool;
  const said = await ask(buildChatPrompt({ ...prompt, findings, tools: webTool ? WEB_TOOL_RULES : undefined }), webTool);
  if (local) {
    // Incord Mini's reply is cleaned in code (localReply.ts): what it repeats of an
    // earlier reply and any claimed action are cut; with nothing left it is asked
    // once more without the chat, and then the answer says so.
    const earlier = req.history.filter((m) => m.role === "assistant").map((m) => m.text.replace(STOPPED_MARK, ""));
    const first = cleanLocalReply(said, earlier);
    const again = first.text ? null : cleanLocalReply(await ask(req.asked, false, plainFor([])), []);
    appLog("chat.local", `copied=${first.copied} claims=${first.claims} retried=${again ? "yes" : "no"} left=${(again ?? first).text ? "some" : "none"}`);
    return (again ?? first).text || NO_NEW_ANSWER;
  }
  const searches = webTool && reader ? searchRequests(said) : null;
  if (!searches || !reader) return said;
  turn.parts[turn.parts.length - 1] = { ...turn.parts[turn.parts.length - 1]!, label: `Deciding to search the web · ${answerer}` };
  hooks.onText("");
  const progress = (done: number) =>
    hooks.onProgress({ stage: "researching", worker: LOCAL_READER_NAME, tasks: searches, done });
  progress(0);
  const searched = await runSearches(searches, req.text, reader, progress, turn.webRead);
  turn.parts.push({ label: `Searching and reading the web · ${LOCAL_READER_NAME}`, note: READER_NOTE });
  hooks.onProgress({ stage: "answering" });
  return ask(buildChatPrompt({ ...prompt, findings: findingsBlock(searched) }), false);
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
  return { startedAt, durationMs: endedAt - startedAt, parts: turn.parts, ...(saved ? { saved } : {}) };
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
