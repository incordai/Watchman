// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { runHarnessTextPrompt } from "../../core/registry";
import type { HarnessEvent } from "../../core/types";
import { localAdapter, ensureLocalRegistered } from "./localAdapter";
import {
  LENGTH_NOTE,
  LOCAL_DEFAULT_PROMPT_TOKENS,
  LOCAL_MAX_ROUNDS,
  LOCAL_REPLY_TIMEOUT_MS,
  LOOP_NOTE,
  localMaxPromptTokens,
  localModelAvailable,
  localModelLoaded,
  promptTokenLimit,
  resetPromptLimitCache,
  runLocalTextPrompt,
} from "./localText";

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

// The owner, 2026-10-30: "the prompt is 1321 tokens; at most 1024 fit". The
// engine had put the model on the processor and said so in its status.
describe("the longest prompt Incord Mini takes now", () => {
  afterEach(() => resetPromptLimitCache());

  it("is the engine's own figure: 1,024 on the processor, 4,096 on the GPU", () => {
    expect(promptTokenLimit({ loaded: true, device: "cpu", max_prompt_tokens: 1024 }, null)).toBe(1024);
    expect(promptTokenLimit({ loaded: true, device: "gpu", max_prompt_tokens: 4096 }, null)).toBe(4096);
    expect(promptTokenLimit({ available: true }, null)).toBe(LOCAL_DEFAULT_PROMPT_TOKENS);
    expect(promptTokenLimit(null, null)).toBe(LOCAL_DEFAULT_PROMPT_TOKENS);
  });

  it("while unloaded, expects the next load where the last one went", () => {
    expect(promptTokenLimit({ loaded: false, max_prompt_tokens: 4096 }, 1024)).toBe(1024);
    expect(promptTokenLimit({ loaded: true, max_prompt_tokens: 4096 }, 1024)).toBe(4096);
  });

  it("is read from the status route and cached", async () => {
    const asked = engineAnswering(200, { available: true, loaded: true, device: "cpu", max_prompt_tokens: 1024 });
    expect(await localMaxPromptTokens(1_000)).toBe(1024);
    expect(await localMaxPromptTokens(2_000)).toBe(1024);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toMatch(/\/v1\/memory\/llm\/status$/);
    // Later, unloaded: the status says 4,096, but the model was last on the processor.
    engineAnswering(200, { available: true, loaded: false, max_prompt_tokens: 4096 });
    expect(await localMaxPromptTokens(60_000)).toBe(1024);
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

  it("asks for the engine's whole budget, streamed, since the engine ends a request on its own clock", async () => {
    const asked = engineAnswering(200, completion("ok"));
    await runLocalTextPrompt({ cwd: "", prompt: "x" });
    const body = JSON.parse(String(asked[0]!.init?.body));
    expect(body.max_tokens).toBe(2048);
    expect(body.stream).toBe(true);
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

  // The owner, 2026-11-18: a computer with no local model is told so, with the engine's reason, not an error.
  it("says the model is not on this computer, and why", async () => {
    engineAnswering(404, {
      error: { message: "the local language model needs 10 GB of memory and this computer has 8 GB", type: "invalid_request_error", code: "model_not_available" },
    });
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "Incord Mini isn't available on this computer: the local language model needs 10 GB of memory and this computer has 8 GB. Pick Claude, Codex or agy for this chat.",
    );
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

/** One streamed piece of text, as the engine sends it. */
const piece = (content: string) =>
  `data: ${JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
/** The closing chunk and `[DONE]`: `finish` is OpenAI's reason, `incord` the engine's own. */
const closing = (finish: string, incord = finish) =>
  `data: ${JSON.stringify({
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    incord_finish: incord,
  })}\n\ndata: [DONE]\n\n`;

/** A body sent in exactly these reads; `open` keeps it from ever ending. */
function stream(reads: (string | Uint8Array)[], open = false): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const read of reads) controller.enqueue(typeof read === "string" ? bytes.encode(read) : read);
      if (!open) controller.close();
    },
  });
}

const sse = (body: ReadableStream<Uint8Array>) =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

/** The engine answering each request in turn with the next of `answers`, recording what it was asked. */
function engineStreaming(...answers: (() => Response)[]) {
  const asked: { messages: { role: string; content: string }[]; stream: boolean; max_tokens: number }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      asked.push(JSON.parse(String(init?.body)));
      const answer = answers[asked.length - 1];
      if (!answer) throw new Error(`asked ${asked.length} times; only ${answers.length} answers set`);
      return answer();
    }),
  );
  return asked;
}

/** Each byte of `text` as a read of its own: every boundary a network could split at. */
const byteByByte = (text: string) => Array.from(new TextEncoder().encode(text), (b) => Uint8Array.of(b));

describe("a streamed reply from Incord Mini", () => {
  it("shows each piece as it is written, and returns exactly what was shown", async () => {
    engineStreaming(() => sse(stream([piece("Hel"), piece("lo, "), piece("Ravi."), closing("stop")])));
    const events: HarnessEvent[] = [];
    const reply = await runLocalTextPrompt({ cwd: "", prompt: "hi", onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: "message.delta", text: "Hel" },
      { type: "message.delta", text: "lo, " },
      { type: "message.delta", text: "Ravi." },
    ]);
    expect(reply).toBe("Hello, Ravi.");
  });

  it("reads the stream however the network splits it: inside a character, a CRLF or a data: prefix", async () => {
    const text = "Café ✓ — naïve 日本";
    const body =
      ": a comment the engine may send to keep the line open\r\n" +
      piece(text).replace(/\n/g, "\r\n") +
      // Two data lines are one event, joined by a newline: still one JSON chunk.
      'data: {"choices":[{"index":0,\ndata: "delta":{"content":"!"},"finish_reason":null}]}\n\n' +
      closing("stop");
    for (const reads of [[body], byteByByte(body)]) {
      engineStreaming(() => sse(stream(reads)));
      const shown: string[] = [];
      const reply = await runLocalTextPrompt({
        cwd: "",
        prompt: "x",
        onEvent: (e) => e.type === "message.delta" && shown.push(e.text),
      });
      expect(reply).toBe(`${text}!`);
      expect(shown.join("")).toBe(reply);
    }
  });

  it("continues a reply that ran to its length, joining the pieces exactly", async () => {
    const first = "Ways to store files:\n1. Local disk\n2. **Cl";
    const asked = engineStreaming(
      () => sse(stream([piece("Ways to store files:\n1. Local disk\n"), piece("2. **Cl"), closing("length")])),
      () => sse(stream([piece("oud** storage"), piece("\n3. Tape"), closing("stop")])),
    );
    const shown: string[] = [];
    const reply = await runLocalTextPrompt({
      cwd: "",
      prompt: "How can I store files?",
      onEvent: (e) => e.type === "message.delta" && shown.push(e.text),
    });
    expect(reply).toBe("Ways to store files:\n1. Local disk\n2. **Cloud** storage\n3. Tape");
    expect(shown.join("")).toBe(reply);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.messages).toEqual([
      { role: "user", content: "How can I store files?" },
      { role: "assistant", content: first },
    ]);
    expect(asked.every((a) => a.stream && a.max_tokens === 2048)).toBe(true);
  });

  it("continues past the engine's own deadline, which it reports as length", async () => {
    engineStreaming(
      () => sse(stream([piece("Part one,"), closing("length", "deadline")])),
      () => sse(stream([piece(" part two."), closing("stop")])),
    );
    expect(await runLocalTextPrompt({ cwd: "", prompt: "x" })).toBe("Part one, part two.");
  });

  it("ends with a one-line note only after its last allowed request still ran to length", async () => {
    const asked = engineStreaming(
      ...Array.from({ length: LOCAL_MAX_ROUNDS }, (_, i) => () => sse(stream([piece(`part ${i + 1}. `), closing("length")]))),
    );
    const shown: string[] = [];
    const reply = await runLocalTextPrompt({
      cwd: "",
      prompt: "x",
      onEvent: (e) => e.type === "message.delta" && shown.push(e.text),
    });
    expect(asked).toHaveLength(LOCAL_MAX_ROUNDS);
    expect(reply).toBe(`part 1. part 2. part 3. part 4. part 5. part 6. ${LENGTH_NOTE}`);
    expect(shown.at(-1)).toBe(LENGTH_NOTE);
    expect(shown.join("")).toBe(reply);
  });

  it("says when the model started repeating itself, and asks no further", async () => {
    const asked = engineStreaming(() => sse(stream([piece("again and again"), closing("stop", "loop")])));
    expect(await runLocalTextPrompt({ cwd: "", prompt: "x" })).toBe(`again and again${LOOP_NOTE}`);
    expect(asked).toHaveLength(1);
  });

  it("keeps everything shown when a continuation is refused, as an engine from before them refuses it", async () => {
    engineStreaming(
      () => sse(stream([piece("The first half"), closing("length")])),
      () =>
        new Response(
          JSON.stringify({ error: { message: "the last message must be the user's", type: "invalid_request_error", code: null } }),
          { status: 400 },
        ),
    );
    expect(await runLocalTextPrompt({ cwd: "", prompt: "x" })).toBe(`The first half${LENGTH_NOTE}`);
  });

  it("says why when the engine fails part-way through the first request", async () => {
    const failing = `data: ${JSON.stringify({ error: { message: "GPU fault while answering", type: "server_error", code: "model_unavailable" } })}\n\n`;
    engineStreaming(() => sse(stream([piece("Half"), failing])));
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow(
      "Incord Mini isn't available right now: GPU fault while answering.",
    );
    // Ended with neither a closing chunk nor [DONE]: the connection went.
    engineStreaming(() => sse(stream([piece("Half")])));
    await expect(runLocalTextPrompt({ cwd: "", prompt: "x" })).rejects.toThrow("lost part-way");
  });

  it("stops at once when the owner stops it, mid-stream or mid-continuation", async () => {
    for (const rounds of [1, 2]) {
      const stop = new AbortController();
      const asked = engineStreaming(
        ...(rounds === 1 ? [] : [() => sse(stream([piece("Done part."), closing("length")]))]),
        () => sse(stream([piece("still writ")], true)),
      );
      const reply = runLocalTextPrompt({
        cwd: "",
        prompt: "x",
        signal: stop.signal,
        onEvent: (e) => e.type === "message.delta" && e.text === "still writ" && stop.abort(new Error("stopped by the owner")),
      });
      await expect(reply).rejects.toThrow("stopped by the owner");
      expect(asked).toHaveLength(rounds);
    }
  });

  it("gives up sooner when the caller caps its own deadline, as the hourly news job does", async () => {
    vi.useFakeTimers();
    try {
      engineStreaming(() => sse(stream([], true)));
      const reply = runLocalTextPrompt({ cwd: "", prompt: "x", capTimeoutMs: 120_000 });
      let settled = false;
      const failed = expect(reply.finally(() => (settled = true))).rejects.toThrow("didn't finish within 2 minutes");
      await vi.advanceTimersByTimeAsync(119_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await failed;
      // A cap longer than the engine's own clock waits no longer than it.
      engineStreaming(() => sse(stream([], true)));
      const long = runLocalTextPrompt({ cwd: "", prompt: "x", capTimeoutMs: 900_000 });
      const longFailed = expect(long).rejects.toThrow("didn't finish within 5 minutes");
      await vi.advanceTimersByTimeAsync(LOCAL_REPLY_TIMEOUT_MS);
      await longFailed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a request whose stream stalls past the engine's own 300 s", async () => {
    vi.useFakeTimers();
    try {
      engineStreaming(() => sse(stream([], true)));
      const reply = runLocalTextPrompt({ cwd: "", prompt: "x", timeoutMs: 180_000 });
      const failed = expect(reply).rejects.toThrow("didn't finish within 5 minutes");
      await vi.advanceTimersByTimeAsync(LOCAL_REPLY_TIMEOUT_MS);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });
});
