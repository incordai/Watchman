import { afterEach, describe, expect, it, vi } from "vitest";
import { runHarnessTextPrompt } from "../../core/registry";
import type { HarnessEvent } from "../../core/types";
import { localAdapter, ensureLocalRegistered } from "./localAdapter";
import { localModelAvailable, localModelLoaded, runLocalTextPrompt } from "./localText";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The engine answering `body` with `status`, recording what it was asked. */
function engineAnswering(status: number, body: unknown) {
  const asked: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push({ url, init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    }),
  );
  return asked;
}

/** A chat completion as `POST /v1/memory/llm/chat/completions` answers it. */
const completion = (content: string) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  model: "incord-mini",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
});

/** Bodies engine 21e905c4 answered in its live test, verbatim. */
const LIVE = {
  statusLoading:
    '{"available":true,"model":"incord-mini","built":true,"loaded":false,"format":null,"answered":0,"last_error":null,"max_tokens":2048,"max_prompt_tokens":4096,"chat_completions":true}',
  statusLoaded:
    '{"available":true,"model":"incord-mini","built":true,"loaded":true,"format":"Q8","answered":1,"last_error":null,"max_tokens":2048,"max_prompt_tokens":4096,"chat_completions":true}',
  reply:
    '{"choices":[{"finish_reason":"stop","index":0,"message":{"content":"Puppy.","role":"assistant"}}],"created":1792257964,"id":"chatcmpl-1a14ae638cc0000","model":"incord-mini","object":"chat.completion","usage":{"completion_tokens":4,"prompt_tokens":41,"total_tokens":45}}',
  busy: '{"error":{"code":"model_busy","message":"the local model is busy; try again shortly","type":"server_error"}}',
  tooLong:
    '{"error":{"code":"context_length_exceeded","message":"the prompt is 7792 tokens; at most 4096 fit","type":"invalid_request_error"}}',
  toolMessage:
    '{"error":{"code":null,"message":"this model calls no tools, so a tool result cannot be sent to it","type":"invalid_request_error"}}',
};

describe("against what engine 21e905c4 really answers", () => {
  const answering = (status: number, body: string, headers?: Record<string, string>) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers })));

  it("offers the model and knows whether it is loaded", async () => {
    answering(200, LIVE.statusLoading);
    expect(await localModelAvailable()).toBe(true);
    expect(await localModelLoaded()).toBe(false);
    answering(200, LIVE.statusLoaded);
    expect(await localModelLoaded()).toBe(true);
  });

  it("reads a reply", async () => {
    answering(200, LIVE.reply);
    expect(await runLocalTextPrompt({ cwd: "", prompt: "a name for a cat?" })).toBe("Puppy.");
  });

  it("explains each refusal", async () => {
    answering(503, LIVE.busy, { "content-type": "application/json", "retry-after": "5" });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "Incord Mini is busy with other replies. Try again in 5 seconds.",
    );
    answering(413, LIVE.tooLong);
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "This chat is too long for Incord Mini: the prompt is 7792 tokens; at most 4096 fit.",
    );
    answering(400, LIVE.toolMessage);
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "The local model couldn't answer (400): this model calls no tools, so a tool result cannot be sent to it",
    );
  });
});

describe("whether Incord Mini can answer", () => {
  it("is offered when the engine has the model and serves the chat route", async () => {
    const asked = engineAnswering(200, {
      available: true,
      chat_completions: true,
      model: "incord-mini",
      built: true,
      loaded: false,
    });
    expect(await localModelAvailable()).toBe(true);
    expect(asked[0]!.url).toMatch(/\/v1\/memory\/llm\/status$/);
  });

  it("is not offered by an engine from before the chat route, which has the model but no flag", async () => {
    // What engine c5c67130 answers: the model is there, the route is not.
    engineAnswering(200, { available: true, model: "incord-mini", built: true, loaded: false, max_prompt_tokens: 4096 });
    expect(await localModelAvailable()).toBe(false);
    engineAnswering(200, { available: true, chat_completions: false });
    expect(await localModelAvailable()).toBe(false);
  });

  it("is not offered when the engine has no model, or no such route", async () => {
    engineAnswering(200, { available: false });
    expect(await localModelAvailable()).toBe(false);
    engineAnswering(404, "not found");
    expect(await localModelAvailable()).toBe(false);
  });

  it("says whether the model still has to load, and nothing when the engine doesn't say", async () => {
    engineAnswering(200, { available: true, chat_completions: true, loaded: false });
    expect(await localModelLoaded()).toBe(false);
    engineAnswering(200, { available: true, chat_completions: true, loaded: true });
    expect(await localModelLoaded()).toBe(true);
    engineAnswering(200, { available: true });
    expect(await localModelLoaded()).toBeNull();
  });

  it("is not offered when the engine is not running", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await localModelAvailable()).toBe(false);
  });
});

describe("a reply from Incord Mini", () => {
  it("sends the prompt as one user message to the engine and shows the reply", async () => {
    const asked = engineAnswering(200, completion("Paris."));
    const events: HarnessEvent[] = [];
    const reply = await runLocalTextPrompt({
      cwd: "",
      prompt: "Capital of France?",
      onEvent: (event) => events.push(event),
    });
    expect(reply).toBe("Paris.");
    expect(events).toEqual([{ type: "message.delta", text: "Paris." }]);
    expect(asked[0]!.url).toMatch(/\/v1\/memory\/llm\/chat\/completions$/);
    expect(asked[0]!.init?.method).toBe("POST");
    const body = JSON.parse(String(asked[0]!.init?.body));
    expect(body.model).toBe("incord-mini");
    expect(body.messages).toEqual([{ role: "user", content: "Capital of France?" }]);
    expect(body.tools).toBeUndefined();
  });

  it("sends the chat's own turns as they are when the Chat window gives them", async () => {
    const asked = engineAnswering(200, completion("Lyon."));
    const messages = [
      { role: "user" as const, content: "Capital of France?" },
      { role: "assistant" as const, content: "Paris." },
      { role: "user" as const, content: "And the second city?" },
    ];
    await runLocalTextPrompt({ cwd: "", prompt: "built prompt that must not be sent", messages });
    expect(JSON.parse(String(asked[0]!.init?.body)).messages).toEqual(messages);
  });

  it("waits out the engine's own 300 s, even when the caller would give up sooner", async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(init.signal!.reason);
            });
            // The engine answers after 250 s: a long first load and a full reply.
            setTimeout(() => resolve(new Response(JSON.stringify(completion("Done.")))), 250_000);
          }),
      ),
    );
    try {
      // The Chat window asks with its CLI deadline, 180 s.
      const reply = runLocalTextPrompt({ cwd: "", prompt: "x", timeoutMs: 180_000 });
      await vi.advanceTimersByTimeAsync(250_000);
      expect(await reply).toBe("Done.");
      expect(aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for a short reply, so decoding at ~15 tokens a second stays well inside the deadline", async () => {
    const asked = engineAnswering(200, completion("ok"));
    await runLocalTextPrompt({ cwd: "", prompt: "x" });
    expect(JSON.parse(String(asked[0]!.init?.body)).max_tokens).toBe(512);
  });

  it("says why when the engine refuses, in the engine's own words", async () => {
    engineAnswering(413, {
      error: {
        message: "prompt is 5120 tokens; the local model takes at most 4096",
        type: "invalid_request_error",
        code: "context_length_exceeded",
      },
    });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "This chat is too long for Incord Mini: prompt is 5120 tokens; the local model takes at most 4096. " +
        "Start a new chat, or pick Claude, Codex or agy for it.",
    );
  });

  it("says when to try again while the engine is busy, from its Retry-After", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { message: "the local model is busy", type: "server_error", code: "model_busy" },
            }),
            { status: 503, headers: { "retry-after": "7" } },
          ),
      ),
    );
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "Incord Mini is busy with other replies. Try again in 7 seconds.",
    );
  });

  it("names a model that cannot run and a reply that ran out of time", async () => {
    engineAnswering(503, {
      error: { message: "the model failed to load", type: "server_error", code: "model_unavailable" },
    });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "Incord Mini isn't available right now: the model failed to load.",
    );
    engineAnswering(504, { error: { message: "no answer within 300 s", type: "server_error", code: "timeout" } });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow("didn't finish within 5 minutes");
  });

  it("keeps the engine's words for a plain bad request", async () => {
    engineAnswering(400, {
      error: { message: "tool messages are not supported", type: "invalid_request_error", code: null },
    });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "The local model couldn't answer (400): tool messages are not supported",
    );
  });

  it("says to update when the engine predates the chat route", async () => {
    engineAnswering(404, "");
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow("too old to chat with Incord Mini");
  });

  it("never shows an empty answer as a reply", async () => {
    engineAnswering(200, completion("   "));
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow("answered with nothing");
  });

  it("answers through the harness registry, as the Chat window asks for it", async () => {
    ensureLocalRegistered();
    engineAnswering(200, completion("Four."));
    const reply = await runHarnessTextPrompt({ harness: "local", cwd: "", prompt: "2 + 2?" });
    expect(reply).toBe("Four.");
  });

  it("refuses a coding turn rather than dropping it", async () => {
    await expect(localAdapter.sendTurn({} as never)).rejects.toThrow("Chat window only");
  });
});
