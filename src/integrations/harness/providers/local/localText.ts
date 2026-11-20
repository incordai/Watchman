// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { fetchEngine, record } from "../../../../features/memory/model/memoryEngine";
import type { PlainTurn, TextPromptInput } from "../../core/registry";

/*
 * The memory engine's own model on this PC (Incord Mini, on the GPU), as a
 * chat-only provider: one-shot replies, no tools, no coding sessions. The
 * engine serves it OpenAI-style at `/v1/memory/llm/chat/completions` and
 * reports it at `/v1/memory/llm/status` (`Inmem` local_model.rs).
 *
 * Registered by `localAdapter.ts`; offered only by the Chat window
 * (`chat/model/chatStore.ts` CHAT_HARNESSES), never by sessions
 * (`sessions/model/session.ts` CHAT_ONLY_HARNESSES). Availability comes from
 * `core/availability.ts`, which asks `localModelAvailable` here.
 */

const STATUS_PATH = "/v1/memory/llm/status";
const CHAT_PATH = "/v1/memory/llm/chat/completions";
/** The engine's name for the model; its catalogue entry is `local:incord-mini` in sessions/model/models.ts. */
export const LOCAL_NATIVE_MODEL = "incord-mini";
/**
 * One request's length cap: the most the engine takes (its `MAX_MAX_TOKENS`).
 * Measured, the model writes ~7.5 tokens a second on the GPU (~2.7 on the
 * processor), so a full 2048 would take ~4.5 minutes; the engine ends a
 * request itself before its 300 s answer clock runs out and says "length",
 * and the reply is then continued by the next request (`LOCAL_MAX_ROUNDS`).
 * With 512 a long answer was cut mid-list ("8. **Cloud") after 68.8 s.
 */
export const LOCAL_MAX_TOKENS = 2048;
/**
 * How many requests one reply may take — the first and its continuations —
 * before it is ended with a note saying it reached the length limit.
 */
export const LOCAL_MAX_ROUNDS = 6;
/**
 * The engine gives one request up to 300 s; waiting a little longer lets its
 * own error arrive rather than a bare timeout. A caller's shorter deadline
 * (the Chat window's, sized for the CLIs) is raised to this, unless the
 * caller caps it (`runLocalTextPrompt` capTimeoutMs). It bounds each
 * request whole — the wait for the answer to start and the streamed reply —
 * since `fetchEngine`'s own timer stops once the answer has started.
 */
export const LOCAL_REPLY_TIMEOUT_MS = 310_000;
/** Shown under a reply that was ended at the length limit rather than finished. */
export const LENGTH_NOTE = "\n\n_(Incord Mini stopped here: the reply reached its length limit.)_";
/** Shown under a reply the engine ended because the model began repeating itself. */
export const LOOP_NOTE = "\n\n_(Incord Mini stopped here: it had started repeating itself.)_";
const STATUS_TIMEOUT_MS = 3_000;

/** The engine's model status, or null when the engine or the route is missing. */
async function localModelStatus(): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetchEngine(STATUS_PATH, { timeoutMs: STATUS_TIMEOUT_MS });
    return response.ok ? record(await response.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the engine can chat with its model: it has the model (`available`)
 * and serves the chat route (`chat_completions`, absent from engines before it).
 */
export async function localModelAvailable(): Promise<boolean> {
  const status = await localModelStatus();
  return status?.available === true && status.chat_completions === true;
}

/**
 * Whether the model is already in memory. False until the first reply loads it
 * (~22 s) and again after 10 idle minutes unload it; null when unknown. Read by
 * the Chat window (`chat/ui/ChatPage.tsx`) to say a reply is starting the model.
 */
export async function localModelLoaded(): Promise<boolean | null> {
  const loaded = (await localModelStatus())?.loaded;
  return typeof loaded === "boolean" ? loaded : null;
}

/** The longest prompt in tokens when the engine does not say: its GPU limit (local_model.rs MAX_PROMPT_TOKENS). */
export const LOCAL_DEFAULT_PROMPT_TOKENS = 4096;
/** How long a read limit is trusted before the engine is asked again. */
const PROMPT_LIMIT_CACHE_MS = 15_000;
let promptLimitCache: { at: number; tokens: number } | null = null;
/** The limit last reported while the model was loaded: the device it is likely to load on again. */
let lastLoadedLimit: number | null = null;

/**
 * The longest prompt the engine takes now, from its status (`max_prompt_tokens`):
 * 4,096 tokens on the GPU, 1,024 on the processor (the owner, 2026-10-30: the
 * model went to the CPU and a 1,321-token chat was refused). While no model is
 * loaded the status says 4,096, but the next load may land on the processor
 * again, so the smaller of that and the limit last seen loaded is used.
 */
export function promptTokenLimit(status: Record<string, unknown> | null, lastLoaded: number | null): number {
  const said = Number(status?.max_prompt_tokens);
  const limit = Number.isFinite(said) && said > 0 ? said : LOCAL_DEFAULT_PROMPT_TOKENS;
  if (status?.loaded === true || lastLoaded === null) return limit;
  return Math.min(limit, lastLoaded);
}

/** `promptTokenLimit` for this engine now, read at most every 15 seconds (`chat/ui/ChatPage.tsx`). */
export async function localMaxPromptTokens(now = Date.now()): Promise<number> {
  if (promptLimitCache && now - promptLimitCache.at < PROMPT_LIMIT_CACHE_MS) return promptLimitCache.tokens;
  const status = await localModelStatus();
  const tokens = promptTokenLimit(status, lastLoadedLimit);
  if (status?.loaded === true) lastLoadedLimit = tokens;
  promptLimitCache = { at: now, tokens };
  return tokens;
}

/** Forget the cached limit (tests). */
export function resetPromptLimitCache(): void {
  promptLimitCache = null;
  lastLoadedLimit = null;
}

/** Seconds to wait before asking again after a busy engine, when it does not say. */
const BUSY_RETRY_SECONDS = 5;

/**
 * What to tell the owner when the engine refuses a reply. The route answers
 * `{error:{message,type,code}}`; `code` says which case it is
 * (`Inmem` local_model.rs), and its message is kept where it
 * carries detail, such as the real token count of a prompt that is too long.
 */
async function refusal(response: Response): Promise<Error> {
  const text = await response.text().catch(() => "");
  let message = "";
  let code: unknown = null;
  try {
    const error = record(JSON.parse(text)).error;
    message = typeof error === "string" ? error : String(record(error).message ?? "");
    code = record(error).code ?? null;
  } catch {
    message = text.length <= 300 ? text.trim() : "";
  }
  // A 404 with no error code is an engine from before the chat route: it reports the model but cannot answer
  // with it. The engine's own 404s carry a code (model_not_found, model_not_available) and are read as such.
  if (response.status === 404 && code === null) {
    return new Error("This Incord Memory is too old to chat with Incord Mini. Update Incord Memory, then try again.");
  }
  const after = Number(response.headers.get("retry-after"));
  return explained(code, message, `The local model couldn't answer (${response.status})`, after);
}

/** The owner's words for an engine error `code`; `fallback` heads an unknown one. */
function explained(code: unknown, message: string, fallback: string, retryAfter = NaN): Error {
  const detail = message ? `: ${message}` : "";
  switch (code) {
    case "model_busy": {
      const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : BUSY_RETRY_SECONDS;
      return new Error(`Incord Mini is busy with other replies. Try again in ${seconds} seconds.`);
    }
    case "context_length_exceeded":
      return new Error(
        `This chat is too long for Incord Mini${detail}. Start a new chat, or pick Claude, Codex or agy for it.`,
      );
    case "model_unavailable":
      return new Error(`Incord Mini isn't available right now${detail}.`);
    // The engine's model_not_available (the owner, 2026-11-18): this computer has no local model, and the engine says why.
    case "model_not_available":
      return new Error(`Incord Mini isn't available on this computer${detail}. Pick Claude, Codex or agy for this chat.`);
    case "timeout":
      return new Error(TIMEOUT_MESSAGE);
    default:
      return new Error(`${fallback}${detail}`);
  }
}

/** Why a request was given up after `ms`: the engine's own 300 s, or a deadline of ours (`askOnce`). */
function timeoutMessage(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const span = minutes >= 1 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.ceil(ms / 1_000)} seconds`;
  return `Incord Mini didn't finish within ${span}. Try a shorter question.`;
}

/** The engine ends a request it could not answer within its 300 s. */
const TIMEOUT_MESSAGE = timeoutMessage(300_000);

/** The reply text of a chat completion, or "" when it carries none. */
export function completionText(body: unknown): string {
  const content = record(record(firstChoice(body)).message).content;
  return typeof content === "string" ? content : "";
}

function firstChoice(body: unknown): unknown {
  const choices = record(body).choices;
  return Array.isArray(choices) ? choices[0] : undefined;
}

/** `promise`, or `signal`'s reason as soon as it aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * The `data` of each server-sent event in `body`, as the event-stream format
 * defines it: lines end in CRLF, LF or CR, `data:` loses one leading space,
 * several `data` lines join with a newline, a blank line ends the event, and
 * comments (`:`) and other fields are skipped. Bytes and lines may be split
 * anywhere between reads — inside a character, a CRLF or a `data:` prefix. An
 * event left unfinished when the stream ends is dropped, as the format says.
 */
export async function* serverSentData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let done = false;
  try {
    while (!done) {
      const read = await abortable(reader.read(), signal);
      done = read.done;
      buffer += done ? decoder.decode() : decoder.decode(read.value, { stream: true });
      for (;;) {
        const end = /\r\n|\r|\n/.exec(buffer);
        if (!end) break;
        // A CR at the very end may be the first half of a CRLF still to come.
        if (end[0] === "\r" && end.index === buffer.length - 1 && !done) break;
        const line = buffer.slice(0, end.index);
        buffer = buffer.slice(end.index + end[0].length);
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line === "data" || line.startsWith("data:")) {
          const value = line.slice(5);
          data.push(value.startsWith(" ") ? value.slice(1) : value);
        }
      }
    }
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** How one request ended: the OpenAI `finish_reason`, and the engine's own (`incord_finish`). */
type RoundEnd = { finishReason: string; incordFinish: string | null };

/**
 * Read one streamed answer, handing each piece of text to `emit` as it
 * arrives. An engine without streaming answers one `chat.completion` instead,
 * read whole.
 */
async function readAnswer(response: Response, signal: AbortSignal, emit: (text: string) => void): Promise<RoundEnd> {
  const streamed = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  if (!streamed || !response.body) {
    const body = await abortable(response.json() as Promise<unknown>, signal);
    emit(completionText(body));
    const finish = record(firstChoice(body)).finish_reason;
    const incord = record(body).incord_finish;
    return {
      finishReason: typeof finish === "string" ? finish : "stop",
      incordFinish: typeof incord === "string" ? incord : null,
    };
  }
  let end: RoundEnd | null = null;
  for await (const data of serverSentData(response.body, signal)) {
    if (data === "[DONE]") return end ?? { finishReason: "stop", incordFinish: null };
    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new Error("Incord Mini sent part of its reply in a form Watchman can't read.");
    }
    const error = record(chunk).error;
    if (error !== undefined) {
      const said = typeof error === "string" ? error : String(record(error).message ?? "");
      throw explained(record(error).code ?? null, said, "Incord Mini stopped part-way");
    }
    const choice = record(firstChoice(chunk));
    const content = record(choice.delta).content;
    if (typeof content === "string") emit(content);
    if (typeof choice.finish_reason === "string") {
      const incord = record(chunk).incord_finish;
      end = { finishReason: choice.finish_reason, incordFinish: typeof incord === "string" ? incord : null };
    }
  }
  if (end) return end;
  throw new Error("The connection to Incord Mini was lost part-way through the reply.");
}

/**
 * The request's effort (the owner, 2026-11-20: Local's effort is high = more thinking, medium = a little, low = none),
 * as OpenAI's `reasoning_effort` field, which is how the engine's OpenAI-style route is spoken to. The engine reads only
 * the fields of `OaRequest` (`Inmem` local_model.rs) and ignores this one until it gains a thinking switch, so today it
 * changes nothing on the engine side; it is sent so the choice reaches the model's route the moment that exists.
 */
export function localEffortField(input: { modelSettings?: Record<string, string> }): { reasoning_effort?: string } {
  const effort = input.modelSettings?.effort?.trim();
  return effort && ["low", "medium", "high"].includes(effort) ? { reasoning_effort: effort } : {};
}

/**
 * One request to the engine, streamed into `emit`, bounded whole by
 * `boundMs`. The caller's `signal` stops it at any point with its own reason.
 */
async function askOnce(
  messages: readonly PlainTurn[],
  input: TextPromptInput,
  boundMs: number,
  emit: (text: string) => void,
): Promise<RoundEnd> {
  const round = new AbortController();
  const timer = setTimeout(() => round.abort(new Error(timeoutMessage(boundMs))), boundMs);
  const stop = () => round.abort(input.signal?.reason);
  if (input.signal?.aborted) stop();
  else input.signal?.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetchEngine(CHAT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: LOCAL_NATIVE_MODEL, messages, max_tokens: LOCAL_MAX_TOKENS, stream: true, ...localEffortField(input) }),
      signal: round.signal,
      timeoutMs: boundMs,
    });
    if (!response.ok) throw await refusal(response);
    return await readAnswer(response, round.signal, emit);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", stop);
  }
}

/**
 * One reply from the local model, no tools, streamed as it is written. It gets
 * the conversation as plain turns when the caller gives them (the Chat window
 * does: a small model is sent the chat itself, nothing added), else the prompt
 * as one user message.
 *
 * NEVER CUT. A request that ends at its length ("length") is continued: the
 * same turns plus the reply so far as an open assistant turn, which the engine
 * carries on from (`Inmem` local_model.rs). Up to
 * `LOCAL_MAX_ROUNDS` requests; only past that, or when a continuation is
 * refused, does the reply end with `LENGTH_NOTE`. Text already shown is never
 * dropped. The returned reply is exactly what was streamed, notes included.
 *
 * EACH REQUEST IS BOUNDED by `LOCAL_REPLY_TIMEOUT_MS`, which a caller's
 * shorter `timeoutMs` (the Chat window's, sized for the CLIs) is raised to.
 * A caller that would rather give up sooner names its own `capTimeoutMs`,
 * honoured when it is shorter: the hourly news job (`mcpSources.ts`
 * askIncordMini) does not hold Incord Mini for five minutes.
 */
export async function runLocalTextPrompt(input: TextPromptInput & { capTimeoutMs?: number }): Promise<string> {
  const messages = input.messages?.length
    ? input.messages
    : [{ role: "user" as const, content: input.prompt }];
  const boundMs = Math.min(input.capTimeoutMs ?? Infinity, Math.max(input.timeoutMs ?? 0, LOCAL_REPLY_TIMEOUT_MS));
  let reply = "";
  const emit = (text: string) => {
    if (!text) return;
    reply += text;
    input.onEvent?.({ type: "message.delta", text });
  };
  for (let round = 1; ; round += 1) {
    const asked = round === 1 ? messages : [...messages, { role: "assistant" as const, content: reply }];
    let end: RoundEnd;
    try {
      end = await askOnce(asked, input, boundMs, emit);
    } catch (error) {
      // A stop is a stop; the first request's failure is the reply's.
      if (round === 1 || input.signal?.aborted) throw error;
      // A continuation that fails (an engine from before continuations, a
      // chat grown too long, a busy model) keeps everything already shown.
      emit(LENGTH_NOTE);
      return reply;
    }
    if (!reply.trim()) throw new Error("The local model answered with nothing.");
    if (end.incordFinish === "loop") {
      emit(LOOP_NOTE);
      return reply;
    }
    if (end.finishReason !== "length") return reply;
    if (round >= LOCAL_MAX_ROUNDS) {
      emit(LENGTH_NOTE);
      return reply;
    }
  }
}
