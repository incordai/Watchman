import { fetchEngine, record } from "../../../../features/memory/model/memoryEngine";
import type { TextPromptInput } from "../../core/registry";

/*
 * The memory engine's own model on this PC (Incord Mini, on the GPU), as a
 * chat-only provider: one-shot replies, no tools, no coding sessions. The
 * engine serves it OpenAI-style at `/v1/memory/llm/chat/completions` and
 * reports it at `/v1/memory/llm/status` (`incord-memory-service` local_model.rs).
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
 * A reply's length cap. Decoding runs at ~13–16 tokens a second, so 512 is
 * already ~35 s on top of reading the prompt (~40 tokens a second) and the
 * first load (~22 s).
 */
export const LOCAL_MAX_TOKENS = 512;
/**
 * The engine gives one request up to 300 s; waiting a little longer lets its
 * own error arrive rather than a bare timeout. A caller's shorter deadline
 * (the Chat window's, sized for the CLIs) is raised to this.
 */
export const LOCAL_REPLY_TIMEOUT_MS = 310_000;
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

/** Seconds to wait before asking again after a busy engine, when it does not say. */
const BUSY_RETRY_SECONDS = 5;

/**
 * What to tell the owner when the engine refuses a reply. The route answers
 * `{error:{message,type,code}}`; `code` says which case it is
 * (`incord-memory-service` local_model.rs), and its message is kept where it
 * carries detail, such as the real token count of a prompt that is too long.
 */
async function refusal(response: Response): Promise<Error> {
  if (response.status === 404) {
    // An engine from before the chat route: it reports the model but cannot answer with it.
    return new Error("This Incord Memory is too old to chat with Incord Mini. Update Incord Memory, then try again.");
  }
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
  const detail = message ? `: ${message}` : "";
  switch (code) {
    case "model_busy": {
      const after = Number(response.headers.get("retry-after"));
      const seconds = Number.isFinite(after) && after > 0 ? after : BUSY_RETRY_SECONDS;
      return new Error(`Incord Mini is busy with other replies. Try again in ${seconds} seconds.`);
    }
    case "context_length_exceeded":
      return new Error(
        `This chat is too long for Incord Mini${detail}. Start a new chat, or pick Claude, Codex or agy for it.`,
      );
    case "model_unavailable":
      return new Error(`Incord Mini isn't available right now${detail}.`);
    case "timeout":
      return new Error("Incord Mini didn't finish within 5 minutes. Try a shorter question.");
    default:
      return new Error(`The local model couldn't answer (${response.status})${detail}`);
  }
}

/** The reply text of a chat completion, or "" when it carries none. */
export function completionText(body: unknown): string {
  const choice = Array.isArray(record(body).choices) ? (record(body).choices as unknown[])[0] : undefined;
  const content = record(record(choice).message).content;
  return typeof content === "string" ? content : "";
}

/**
 * One reply from the local model, no tools. It gets the conversation as plain
 * turns when the caller gives them (the Chat window does: a small model is
 * sent the chat itself, nothing added), else the prompt as one user message.
 */
export async function runLocalTextPrompt(input: TextPromptInput): Promise<string> {
  const messages = input.messages?.length
    ? input.messages
    : [{ role: "user" as const, content: input.prompt }];
  const response = await fetchEngine(CHAT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: LOCAL_NATIVE_MODEL,
      messages,
      max_tokens: LOCAL_MAX_TOKENS,
    }),
    signal: input.signal,
    timeoutMs: Math.max(input.timeoutMs ?? 0, LOCAL_REPLY_TIMEOUT_MS),
  });
  if (!response.ok) throw await refusal(response);
  const text = completionText(await response.json());
  if (!text.trim()) throw new Error("The local model answered with nothing.");
  // The engine sends the reply whole, so it arrives as one piece.
  input.onEvent?.({ type: "message.delta", text });
  return text;
}
