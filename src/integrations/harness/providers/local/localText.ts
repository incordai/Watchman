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
/** A reply's length cap: chat answers are short, and decoding runs on the GPU beside everything else. */
export const LOCAL_MAX_TOKENS = 1024;
/** The first call loads the model (~22 s) and reads the prompt at ~40 tokens a second. */
const REPLY_TIMEOUT_MS = 180_000;
const STATUS_TIMEOUT_MS = 3_000;

/** Whether the engine has the model to serve; false when the engine or the route is missing. */
export async function localModelAvailable(): Promise<boolean> {
  try {
    const response = await fetchEngine(STATUS_PATH, { timeoutMs: STATUS_TIMEOUT_MS });
    if (!response.ok) return false;
    return record(await response.json()).available === true;
  } catch {
    return false;
  }
}

/** The engine's own words for a refused reply (`{error:{message}}`), else its status. */
async function refusal(response: Response): Promise<Error> {
  if (response.status === 404) {
    // An engine from before the chat route: it reports the model but cannot answer with it.
    return new Error("This Incord Memory is too old to chat with Incord Mini. Update Incord Memory, then try again.");
  }
  const text = await response.text().catch(() => "");
  let message = "";
  try {
    const error = record(JSON.parse(text)).error;
    message = typeof error === "string" ? error : String(record(error).message ?? "");
  } catch {
    message = text.length <= 300 ? text.trim() : "";
  }
  return new Error(`The local model couldn't answer (${response.status})${message ? `: ${message}` : ""}`);
}

/** The reply text of a chat completion, or "" when it carries none. */
export function completionText(body: unknown): string {
  const choice = Array.isArray(record(body).choices) ? (record(body).choices as unknown[])[0] : undefined;
  const content = record(record(choice).message).content;
  return typeof content === "string" ? content : "";
}

/** One reply from the local model: the whole prompt as one user message, no tools. */
export async function runLocalTextPrompt(input: TextPromptInput): Promise<string> {
  const response = await fetchEngine(CHAT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: LOCAL_NATIVE_MODEL,
      messages: [{ role: "user", content: input.prompt }],
      max_tokens: LOCAL_MAX_TOKENS,
    }),
    signal: input.signal,
    timeoutMs: input.timeoutMs ?? REPLY_TIMEOUT_MS,
  });
  if (!response.ok) throw await refusal(response);
  const text = completionText(await response.json());
  if (!text.trim()) throw new Error("The local model answered with nothing.");
  // The engine sends the reply whole, so it arrives as one piece.
  input.onEvent?.({ type: "message.delta", text });
  return text;
}
